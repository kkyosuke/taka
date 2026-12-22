import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { resolveActor, manage } from "../../src/server/tasks/identity.ts";
import { agentInbox, getPendingActions } from "../../src/server/tasks/inbox.ts";
import { getInstructions, updateInstructions, listInstructionHistory } from "../../src/server/tasks/instructions.ts";
import { boardSnapshot, detail, saveRequest } from "../../src/server/tasks/service.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";

async function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('a','a@example.test'),('b','b@example.test')");
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = await resolveActor(db, null, async () => "a");
  const other = await resolveActor(db, null, async () => "b");
  const boardId = owner.boardId;
  sqlite.prepare("INSERT INTO agent (id, board_id, name, created_at, manage_projects) VALUES ('m', ?, 'テストAI', 0, 1)").run(boardId);
  const ai = { agentId:"m", boardId };
  const grant = (manageInstructions:boolean) =>
    manage(db, owner, ["agents","m"], "PATCH", {manageInstructions});
  return {db, owner, other, ai, grant, sqlite};
}

test("指示の読み取りと更新権限を分離し、同じ版で競合したら片方だけを記録する", async t => {
  const {db, owner, other, ai, grant} = await fixture(t);
  const get = () => getInstructions(db, ai, {});
  assert.deepEqual(await get(), {instructions:"",version:0,can_update:false});
  const edit = {instructions:"簡潔に報告",version:0};
  await assert.rejects(updateInstructions(db, ai, edit), {status:403});
  await assert.rejects(manage(db, ai, ["agents","m"], "PATCH", {manageInstructions:true}),{status:403});
  await assert.rejects(manage(db, other, ["agents","m"], "PATCH", {manageInstructions:true}),{status:404});
  await grant(true);
  assert.equal((await get()).can_update,true);
  const race = await Promise.allSettled([updateInstructions(db, ai, edit), updateInstructions(db, owner, {...edit,instructions:"別の指示"})]);
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  const failed = race.find(r=>r.status==="rejected");
  assert.equal(failed?.reason.status,409);
  const saved = await get();
  assert.equal(saved.version,1);
  assert.deepEqual(await updateInstructions(db, ai, {version:1,instructions:saved.instructions}),{version:1,changed:false});
  assert.equal((await listInstructionHistory(db,ai,{})).history.length,1);
  assert.equal((await getInstructions(db,other,{})).instructions,"");
  assert.equal((await listInstructionHistory(db,other,{})).history.length,0);
  const wrong = {...ai,boardId:other.boardId};
  await assert.rejects(getInstructions(db, wrong, {}),{status:403});
  await assert.rejects(updateInstructions(db, wrong, edit),{status:403});
  await assert.rejects(getInstructions(db, {...owner,boardId:other.boardId},{}),{status:403});
  await grant(false);
  await assert.rejects(updateInstructions(db, ai, {...edit,version:1}),{status:403});
  await manage(db,owner,["agents","m"],"DELETE",{});
  await assert.rejects(get(),{status:403});
  await assert.rejects(listInstructionHistory(db,ai,{}),{status:403});
  assert.equal((await getInstructions(db,owner,{})).version,1);
});

test("設定・プロジェクト・MCPから見える版と本文が一致し、古い編集で上書きしない", async t => {
  const {db, owner, other, ai, grant, sqlite} = await fixture(t);
  const options = { name:"読書",color:"#0066ff",defaults:{instructions:"既存の指示",agentId:"m"} };
  const p = await saveProject(db,owner,options);
  const foreign = await saveProject(db,other,{name:"他人",color:"#0055ff"});
  const target = {project_id:p.id};
  const get = () => getInstructions(db,ai,target);
  assert.equal((await get()).version,1);
  assert.equal((await get()).instructions,"既存の指示");
  await grant(true);
  for (const project_id of [foreign.id,"unknown"]) {
    await assert.rejects(getInstructions(db,ai,{project_id}),{status:404});
    await assert.rejects(updateInstructions(db,ai,{project_id,version:1,instructions:"変更不可"}),{status:404});
    await assert.rejects(listInstructionHistory(db,ai,{project_id}),{status:404});
  }
  assert.deepEqual(await updateInstructions(db,ai,{...target,version:1,instructions:"既存の指示"}),
    {version:1,changed:false});
  await saveProject(db,owner,{...options,name:"改名だけ",instructionsVersion:1},p.id);
  assert.equal((await get()).version,1);
  await updateInstructions(db,owner,{version:1,instructions:"全体"});
  assert.equal((await get()).board_instructions,"全体");
  await assert.rejects(updateInstructions(db,ai,{...target,version:1,instructions:"古い版"}),{status:409});
  assert.equal((await get()).instructions,"既存の指示");
  await updateInstructions(db,ai,{...target,version:2,instructions:"テストする"});
  const project = (await boardSnapshot(db,owner)).projects[0];
  assert.equal(project.instructionsVersion,3);
  assert.deepEqual(project.defaults,{instructions:"テストする",agentId:"m",icon:null});
  const task = await saveRequest(db,owner,{requestId:crypto.randomUUID(),title:"確認",projectId:p.id});
  assert.deepEqual((await detail(db,ai,task.id)).projectGuidance,{instructions:"テストする"});
  await assert.rejects(saveProject(db,owner,{...options,instructionsVersion:1},p.id),{status:409});
  await saveProject(db,owner,{...options,instructionsVersion:3},p.id);
  assert.equal((await get()).instructions,"既存の指示");
  assert.equal((await get()).version,4);
  const {history} = await listInstructionHistory(db,ai,target);
  assert.deepEqual(history.map(h=>[h.version,h.updated_by]),[[4,null],[3,"テストAI"],[1,null]]);
  assert.equal((await agentInbox(db,ai)).instructions_version,4);
  const inbox = (await getPendingActions(db,ai,{limit:10,offset:0})).agent_inbox;
  assert.equal(inbox.instructions_version,4);
  assert.doesNotMatch(JSON.stringify(inbox),/テストする|全体|既存の指示/);
  sqlite.prepare("UPDATE project SET archived_at=1 WHERE id=?").run(p.id);
  await assert.rejects(get(),{status:404});
  await assert.rejects(updateInstructions(db,ai,{...target,version:4,instructions:"無効"}),{status:404});
});

test("プロジェクト指示の履歴保存が失敗したら本文も巻き戻す", async t => {
  const {db, owner, ai, sqlite, grant} = await fixture(t);
  const p = await saveProject(db, owner, { name:"試験", color:"#0066ff", defaults:{instructions:"初期"} });
  await grant(true);
  sqlite.exec("CREATE TRIGGER fail_revision BEFORE INSERT ON instruction_revision BEGIN SELECT RAISE(ABORT, 'revision error'); END;");
  const target = {project_id:p.id};
  await assert.rejects(updateInstructions(db,ai,{...target,version:1,instructions:"変更"}));
  await assert.rejects(saveProject(db,owner,{defaults:{instructions:"変更"},instructionsVersion:1},p.id));
  const current = await getInstructions(db,ai,target);
  assert.equal(current.version,1);
  assert.equal(current.instructions,"初期");
  assert.equal((await listInstructionHistory(db,ai,target)).history.length,1);
});

test("指示の境界値と解除、履歴のページングに余分な情報を含めない", async t => {
  const {db,owner,ai} = await fixture(t);
  for (const input of [{}, {version:0}, {instructions:"未指定"}, {version:0,instructions:"x".repeat(4001)},
    {version:0,instructions:"a\0b"}, {version:-1,instructions:"無効"},{version:0,instructions:"改変",board_id:"別"},
    {project_id:"x",version:0,instructions:"x".repeat(1201)}]) {
    await assert.rejects(updateInstructions(db,owner,input),{status:400});
  }
  await updateInstructions(db,owner,{version:0,instructions:"a".repeat(4000)});
  for (let version=1;version<12;version++)
    await updateInstructions(db,owner,{version,instructions:version===11 ? "" : "ルール"+version});
  const page = await listInstructionHistory(db,ai,{});
  assert.equal(page.version,12);
  assert.equal(page.history[0].instructions,"");
  assert.equal(page.history.length,10);
  assert.equal(page.next_before_version,3);
  const end = await listInstructionHistory(db,ai,{before_version:page.next_before_version});
  assert.deepEqual(end.history.map(r=>r.version),[2,1]);
  assert.equal(end.next_before_version,null);
  assert.equal((await getInstructions(db,ai,{})).instructions,"");
});
