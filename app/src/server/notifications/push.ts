import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { SignJWT, importJWK } from "jose";
import { createPrivateKey, createPublicKey } from "node:crypto";
import type { TaskDatabase } from "../db/queries.ts";
import { pushSubscription as sub, userRestriction } from "../db/schema/operations.ts";
import { board } from "../db/schema/board.ts";
import { taskState } from "../db/schema/task.ts";
import { accepted } from "../legal.ts";
import type { Actor } from "../tasks/identity.ts";
import { bad, fields, forbidden, value, type Input } from "../tasks/validation.ts";

function keys(raw: string) {
  const key = createPrivateKey({key:JSON.parse(raw),format:"jwk"});
  const {x,y,crv} = createPublicKey(key).export({format:"jwk"});
  if (crv!=="P-256" || !x || !y) bad();
  const publicKey = Buffer.concat([Buffer.from([4]),Buffer.from(x,"base64url"),Buffer.from(y,"base64url")]).toString("base64url");
  return {publicKey,key};
}

function target(raw:unknown) {
  const url = URL.parse(value(raw,2048));
  if (!url || url.protocol!=="https:" || url.username || url.password || url.port || url.hash ||
    !["fcm.googleapis.com","updates.push.services.mozilla.com","web.push.apple.com"].includes(url.hostname)
    || url.pathname.length<8) bad("この通知サービスには対応していません。");
  return url;
}

export async function configurePush(db:TaskDatabase,actor:Actor,secret:string|undefined,input?:Input) {
  if (!actor.userId) forbidden();
  if (!input) return {publicKey:secret ? keys(secret).publicKey : null};
  fields(input,"endpoint","enabled");
  const endpoint=target(input.endpoint).href, userId=actor.userId;
  const own=and(eq(sub.endpoint,endpoint),eq(sub.userId,userId));
  if (input.enabled===false) {
    await db.delete(sub).where(own);
    return {enabled:false};
  }
  if (input.enabled!==true || !secret) bad();
  await db.insert(sub).values({endpoint,userId}).onConflictDoNothing();
  const [row]=await db.select({id:sub.userId}).from(sub).where(own);
  if (!row) forbidden();
  return {enabled:true};
}

// Use an empty, authenticated Web Push. No task text, user identifier or URL
// leaves the board. The service worker displays a fixed notice.
export async function deliverPush(db:TaskDatabase, secret:string, origin:string, send=fetch, now=Date.now()) {
  const {key,publicKey}=keys(secret);
  const signer=await importJWK(key.export({format:"jwk"}),"ES256");
  const jobs=await db.select().from(sub).where(lte(sub.nextAt,now)).orderBy(sub.nextAt).limit(5);
  for (const job of jobs) {
    if (!job.eventId) continue;
    const own=and(eq(sub.endpoint,job.endpoint),eq(sub.userId,job.userId),eq(sub.eventId,job.eventId));
    const [claimed]=await db.update(sub).set({nextAt:null,attempts:sql`attempts+1`})
      .where(and(own,lte(sub.nextAt,now))).returning({id:sub.userId});
    if (!claimed) continue;
    const [valid]=await db.select({id:board.id}).from(board)
      .innerJoin(taskState,eq(taskState.boardId,board.id))
      .leftJoin(userRestriction,eq(userRestriction.userId,board.ownerId))
      .where(and(eq(board.ownerId,job.userId),isNull(userRestriction.userId),
        eq(taskState.latestEventId,job.eventId),eq(taskState.status,"waiting_for_input"),
        eq(taskState.latestKind,"question")));
    if (!valid || !await accepted(db,{userId:job.userId})) continue;
    const url=target(job.endpoint);
    const token=await new SignJWT({sub:origin}).setProtectedHeader({alg:"ES256",typ:"JWT"})
      .setAudience(url.origin).setExpirationTime("1h").sign(signer);
    let status=503;
    try {
      const res=await send(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(4000),
        headers:{TTL:"900",Authorization:`vapid t=${token}, k=${publicKey}`}});
      status=res.status;
      await res.body?.cancel();
    } catch { /* Retry transient failures without logging the endpoint. */ }
    if (status===404 || status===410) await db.delete(sub).where(own);
    else if ((status===429 || status>=500) && job.attempts<2)
      await db.update(sub).set({nextAt:now+60000*2**job.attempts}).where(own);
  }
}
