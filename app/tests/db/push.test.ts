import assert from "node:assert/strict";
import {test} from "node:test";
import {generateKeyPairSync} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {migrateDomain} from "../../scripts/domain.ts";
import {localDatabase} from "../../src/server/db/local.ts";
import {configurePush,deliverPush} from "../../src/server/notifications/push.ts";
import {recordEvent,saveRequest} from "../../src/server/tasks/service.ts";

test("Web Pushは所有者の質問だけを本文なしで通知し、期限切れの端末を解除", async t=>{
  const sqlite=new DatabaseSync(":memory:");
  t.after(()=>sqlite.close());
  sqlite.exec("CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'),('v','v@example.test')");
  migrateDomain(sqlite);
  sqlite.exec("INSERT INTO board VALUES ('b','u',0),('c','v',0); INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','AI',0); INSERT INTO legal_acceptance SELECT 'u',kind,version,123 FROM legal_document");
  const db=localDatabase(sqlite), owner={boardId:"b",userId:"u"}, ai={boardId:"b",agentId:"a"};
  const secret=JSON.stringify(generateKeyPairSync("ec",{namedCurve:"prime256v1"}).privateKey.export({format:"jwk"}));
  const endpoint="https://fcm.googleapis.com/fcm/send/abc";
  const input={endpoint,enabled:true};
  await assert.rejects(configurePush(db,ai,secret,input),{status:403});
  await assert.rejects(configurePush(db,owner,secret,{...input,endpoint:"https://fcm.googleapis.com.example.org/fcm/send/abc"}),{status:400});
  await configurePush(db,owner,secret,input);
  await assert.rejects(configurePush(db,{boardId:"c",userId:"v"},secret,input),{status:403});
  const ask=async()=>{
    const task=await saveRequest(db,owner,{requestId:crypto.randomUUID(),title:"社外秘"});
    await recordEvent(db,ai,task.id,"claim",{});
    return recordEvent(db,ai,task.id,"questions",{version:1,message:"質問"});
  };
  const q=await ask();
  await recordEvent(db,owner,q.id,"replies",{version:2,questionId:q.latestEventId,message:"回答"});
  const requests:Request[]=[];
  const send:typeof fetch=async (url,init)=>{
    requests.push(new Request(url,init));
    return new Response(null,{status:410});
  };
  const flush=()=>deliverPush(db,secret,"https://example.org",send);
  await flush();
  assert.equal(requests.length,0);
  await ask();
  await flush();
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,endpoint);
  assert.equal(requests[0].body,null);
  assert.match(requests[0].headers.get("Authorization")!,/^vapid t=.+, k=/);
  assert.equal(sqlite.prepare("SELECT * FROM push_subscription").get(),undefined);
});
