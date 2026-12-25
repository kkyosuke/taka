import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { resolveActor, manage } from "../../src/server/tasks/identity.ts";
import { agentInbox, getPendingActions } from "../../src/server/tasks/inbox.ts";
import {
  getInstructions,
  listInstructionHistory,
  listInstructionSummary,
  resolveHookInstructions,
  updateInstructions, updateInstructionsBatch,
} from "../../src/server/tasks/instructions.ts";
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
  assert.deepEqual(await get(), {hook:"on_claim",instructions:"",version:0,can_update:false});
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
  assert.deepEqual(await updateInstructions(db, ai, {version:1,instructions:saved.instructions}),{version:1,hook:"on_claim",changed:false});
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
    await assert.rejects(listInstructionSummary(db,ai,{project_id}),{status:404});
  }
  assert.deepEqual(await updateInstructions(db,ai,{...target,version:1,instructions:"既存の指示"}),
    {version:1,hook:"on_claim",changed:false});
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
  await assert.rejects(listInstructionSummary(db,ai,target),{status:404});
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
    {project_id:"x",version:0,instructions:"x".repeat(1201)},
    {hook:"unknown",version:0,instructions:"無効"},
    {hook:"on_pick",project_id:"x",version:0,instructions:"全体限定"},
    {hook:"on_intake",project_id:"x",version:0,instructions:"全体限定"}]) {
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

test("Hookごとの分離管理・一覧サマリー・自動同封解決・DB制約を検証する", async t => {
  const {db, owner, other, ai, grant, sqlite} = await fixture(t);
  await grant(true);
  const p = await saveProject(db, owner, { name:"TAKA開発", color:"#205bda" });
  const legacyProjectId = "legacy-p";
  sqlite.prepare("INSERT INTO project (id, board_id, name, color, created_at, defaults) VALUES (?, ?, '旧案件', '#1144cc', 0, ?)")
    .run(legacyProjectId, owner.boardId, JSON.stringify({ agentId: null, icon: null, instructions: "旧プロジェクトの着手ルール" }));

  // 未設定では自動同封は省略される
  assert.equal(await resolveHookInstructions(db, ai, "on_pick"), undefined);
  assert.equal(await resolveHookInstructions(db, ai, "on_claim", { projectId: p.id }), undefined);

  // 各 Hook に独立して登録し、履歴とサマリーが混ざらないことを確認
  await updateInstructions(db, owner, { hook: "on_pick", version: 0, instructions: "返信待ちを優先する。" });
  await updateInstructions(db, owner, { hook: "on_claim", version: 1, instructions: "着手前に要件を読む。" });
  await updateInstructions(db, ai, { hook: "on_claim", project_id: p.id, version: 2, instructions: "共通コンボボックスを使う。" });
  await updateInstructions(db, owner, { hook: "on_resume", project_id: p.id, version: 3, instructions: "修正後に再テストする。" });
  await updateInstructions(db, owner, { hook: "before_review", version: 4, instructions: "結論から報告する。" });
  await updateInstructions(db, owner, { hook: "on_complete", project_id: p.id, version: 5, instructions: "残課題を提案する。" });

  // プロジェクトの on_resume / on_complete 更新は project.defaults.instructions (on_claim) を上書きしない
  const snapshotProject = (await boardSnapshot(db, owner)).projects.find(item => item.id === p.id)!;
  assert.equal(snapshotProject.instructionsVersion, 3);
  assert.equal(snapshotProject.defaults?.instructions, "共通コンボボックスを使う。");
  await saveProject(db, owner, {
    name: "TAKA開発", color: "#205bda",
    defaults: { agentId: null, icon: null, instructions: "共通コンボボックスを使う。" },
    instructionsVersion: 3,
  }, p.id);

  // ボード全体のサマリー（本文は含まない）
  const boardSummary = await listInstructionSummary(db, owner, {});
  assert.equal(boardSummary.version, 6);
  assert.doesNotMatch(JSON.stringify(boardSummary), /返信待ち|要件を読む|コンボボックス/);
  const boardByHook = new Map(boardSummary.hooks.map(item => [item.hook, item]));
  assert.equal(boardByHook.get("on_pick")?.board_configured, true);
  assert.equal(boardByHook.get("on_claim")?.board_configured, true);
  assert.equal(boardByHook.get("on_resume")?.board_configured, false);
  assert.equal(boardByHook.get("before_review")?.board_configured, true);
  assert.equal(boardByHook.get("on_intake")?.board_configured, false);
  assert.equal(boardByHook.get("on_complete")?.board_configured, false);

  // プロジェクト別のサマリーと旧プロジェクト引き継ぎ
  const projectSummary = await listInstructionSummary(db, owner, { project_id: p.id });
  const projByHook = new Map(projectSummary.hooks.map(item => [item.hook, item]));
  assert.equal(projByHook.get("on_claim")?.board_configured, true);
  assert.equal(projByHook.get("on_claim")?.project_configured, true);
  assert.equal(projByHook.get("on_resume")?.board_configured, false);
  assert.equal(projByHook.get("on_resume")?.project_configured, true);
  assert.equal(projByHook.get("before_review")?.board_configured, true);
  assert.equal(projByHook.get("before_review")?.project_configured, false);
  assert.equal(projByHook.get("on_pick")?.project_supported, false);
  assert.equal(projByHook.get("on_pick")?.project_configured, false);

  const legacySummary = await listInstructionSummary(db, owner, { project_id: legacyProjectId });
  assert.equal(legacySummary.hooks.find(h => h.hook === "on_claim")?.project_configured, true);

  // 履歴は Hook 単位で分離される
  assert.deepEqual((await listInstructionHistory(db, ai, { hook: "on_pick" })).history.map(h => h.version), [1]);
  assert.deepEqual((await listInstructionHistory(db, ai, { hook: "on_claim" })).history.map(h => h.version), [2]);
  assert.deepEqual((await listInstructionHistory(db, ai, { hook: "on_resume", project_id: p.id })).history.map(h => h.version), [4]);

  // 自動同封（resolveHookInstructions）の検証
  const claimApplied = await resolveHookInstructions(db, ai, "on_claim", { projectId: p.id });
  assert.deepEqual(claimApplied, {
    hook: "on_claim",
    label: "タスクを始めるとき",
    version: 6,
    board: "着手前に要件を読む。",
    project: "共通コンボボックスを使う。",
    note: "作業・報告の参考ルールです。TAKA の権限・担当・承認条件は変更しません。",
  });
  const resumeApplied = await resolveHookInstructions(db, ai, "on_resume", { projectId: p.id });
  assert.equal(resumeApplied?.board, undefined);
  assert.equal(resumeApplied?.project, "修正後に再テストする。");

  // taskId からプロジェクトを解決（submit_artifact 用）
  const createdTask = await saveRequest(db, owner, { requestId: crypto.randomUUID(), title: "報告テスト", projectId: p.id });
  const reviewApplied = await resolveHookInstructions(db, ai, "before_review", { taskId: createdTask.id });
  assert.equal(reviewApplied?.board, "結論から報告する。");
  assert.equal(reviewApplied?.project, undefined);
  await updateInstructions(db, owner, { hook: "before_review", project_id: p.id, version: 6, instructions: "スクショを添付する。" });
  const reviewWithProject = await resolveHookInstructions(db, ai, "before_review", { taskId: createdTask.id });
  assert.equal(reviewWithProject?.board, "結論から報告する。");
  assert.equal(reviewWithProject?.project, "スクショを添付する。");

  // 空文字で解除するとサマリーが未設定になり、自動同封からも外れる
  await updateInstructions(db, owner, { hook: "on_pick", version: 7, instructions: "" });
  assert.equal((await listInstructionSummary(db, owner, {})).hooks.find(h => h.hook === "on_pick")?.board_configured, false);
  assert.equal(await resolveHookInstructions(db, ai, "on_pick"), undefined);

  // 別ボード・別プロジェクト・アーカイブ済みプロジェクトの遮断
  assert.equal(await resolveHookInstructions(db, { agentId: "m", boardId: other.boardId }, "on_claim"), undefined);
  assert.equal(await resolveHookInstructions(db, ai, "on_resume", { projectId: "missing" }), undefined);
  const otherTask = await saveRequest(db, other, { requestId: crypto.randomUUID(), title: "別ボード" });
  assert.equal(await resolveHookInstructions(db, other, "before_review", { taskId: createdTask.id }), undefined);
  assert.equal((await resolveHookInstructions(db, ai, "before_review", { taskId: otherTask.id }))?.project, undefined);
  sqlite.prepare("UPDATE project SET archived_at = 1 WHERE id = ?").run(p.id);
  const archivedClaim = await resolveHookInstructions(db, ai, "on_claim", { projectId: p.id });
  assert.equal(archivedClaim?.board, "着手前に要件を読む。");
  assert.equal(archivedClaim?.project, undefined);
  assert.equal(await resolveHookInstructions(db, ai, "on_resume", { projectId: p.id }), undefined);

  // DB CHECK 制約の検証（無効な hook、ボード全体限定 hook への project_id 付与を拒否）
  assert.throws(() => {
    sqlite.prepare("INSERT INTO instruction_revision (board_id, version, project_id, agent_id, instructions, created_at, hook) VALUES (?, 99, NULL, NULL, 'x', 0, 'invalid')").run(owner.boardId);
  }, /CHECK constraint failed/);
  assert.throws(() => {
    sqlite.prepare("INSERT INTO instruction_revision (board_id, version, project_id, agent_id, instructions, created_at, hook) VALUES (?, 100, ?, NULL, 'x', 0, 'on_pick')").run(owner.boardId, p.id);
  }, /CHECK constraint failed/);
  assert.throws(() => {
    sqlite.prepare("INSERT INTO instruction_revision (board_id, version, project_id, agent_id, instructions, created_at, hook) VALUES (?, 101, ?, NULL, 'x', 0, 'on_intake')").run(owner.boardId, p.id);
  }, /CHECK constraint failed/);
});

test("一括更新は指定した変更だけを共通の1版で履歴化し、失敗時は全体を戻す", async t => {
  const {db, owner, other, ai, grant, sqlite} = await fixture(t);
  const p = await saveProject(db,owner,{name:"検証",color:"#336699"});
  const foreign = await saveProject(db,other,{name:"別",color:"#336699"});
  const target = {project_id:p.id};
  const resume = {hook:"on_resume",instructions:"再開"};
  const claim = {hook:"on_claim",instructions:"開始"};
  const end = {hook:"on_complete",instructions:"完了"};
  const batch = { ...target, version:0, changes:[resume,claim,end] };
  const run = (input:Record<string,unknown>) => updateInstructionsBatch(db,ai,input);
  const history = async (hook:string) => (await listInstructionHistory(db,ai,{...target,hook})).history;
  await assert.rejects(run(batch),{status:403});
  await grant(true);
  await assert.rejects(run({...batch,project_id:foreign.id}),{status:404});
  for (const changes of [[],[claim,claim],[claim,{...end,hook:"on_pick"}],[claim,{...end,hook:"bad"}],
    [claim,{...end,instructions:"x".repeat(1201)}],[claim,{...end,project_id:"other"}]]) {
    await assert.rejects(run({...batch,changes}),{status:400});
  }
  assert.equal((await getInstructions(db,ai,target)).version,0);
  assert.deepEqual(await run(batch),{version:1,changed:true,changed_hooks:["on_resume","on_claim","on_complete"]});
  assert.deepEqual(await run({...batch,version:1}),{version:1,changed:false,changed_hooks:[]});
  await assert.rejects(run(batch),{status:409});
  await assert.rejects(run({...batch,version:1,changes:[claim,{...resume,instructions:"x".repeat(1201)}]}),{status:400});
  for (const c of batch.changes) {
    assert.deepEqual((await history(c.hook)).map(r=>[r.version,r.instructions,r.updated_by]),[[1,c.instructions,"テストAI"]]);
    assert.equal((await getInstructions(db,ai,{...target,hook:c.hook})).instructions,c.instructions);
    assert.equal((await getInstructions(db,ai,{hook:c.hook})).instructions,"");
  }
  assert.deepEqual(await run({...target,version:1,changes:[claim,{...resume,instructions:""}]}),
    {version:2,changed:true,changed_hooks:["on_resume"]});
  assert.equal((await history("on_claim")).length,1);
  assert.equal((await history("on_complete")).length,1);
  const summary = await listInstructionSummary(db,ai,target);
  assert.equal(summary.hooks.find(h=>h.hook==="on_resume")?.project_configured,false);
  assert.equal(summary.hooks.find(h=>h.hook==="on_complete")?.project_version,1);
  assert.equal((await resolveHookInstructions(db,ai,"on_complete",{projectId:p.id}))?.project,"完了");
  sqlite.exec("CREATE TRIGGER batch_abort BEFORE INSERT ON instruction_revision BEGIN SELECT RAISE(ABORT,'stop'); END;");
  await assert.rejects(run({...target,version:2,changes:[resume,{...claim,instructions:"取り消す"}]}),/stop/);
  assert.equal((await getInstructions(db,ai,target)).instructions,"開始");
  assert.equal((await history("on_resume")).length,2);
  sqlite.exec("DROP TRIGGER batch_abort");
  const race = await Promise.allSettled(["甲","乙"].map(instructions=>run({version:2,
    changes:[{hook:"on_pick",instructions},{hook:"on_intake",instructions}]})));
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  const pick = await getInstructions(db,ai,{hook:"on_pick"});
  assert.equal(pick.version,3);
  assert.equal((await getInstructions(db,ai,{hook:"on_intake"})).instructions,pick.instructions);
  assert.equal((await updateInstructions(db,ai,{version:3,instructions:"互換"})).version,4);
});

test("プロジェクト追加・編集モーダルは項目名を「詳細」とし注記を詳細向けに統一する", () => {
  const source = readFileSync("../docs/mockups/settings.js", "utf8");
  assert.match(source, /<label>詳細<textarea name="instructions"/);
  assert.match(source, /<small>詳細は担当AIに共有されます。秘密情報は入力しないでください。<\/small>/);
  assert.doesNotMatch(source, /作業・レビューのルール/);
  assert.doesNotMatch(source, /ルールは担当AIに共有されます/);
});

test("AIへの指示画面（instructions.js）は learningPanel を [data-learning-panel] から取得し未定義例外を起こさない", () => {
  const source = readFileSync("public/live/instructions.js", "utf8");
  assert.match(source, /data-learning-panel/);
  assert.match(source, /const learningPanel = find\("\[data-learning-panel\]"\);/);
  assert.match(source, /learningPanel\.hidden = Boolean\(selectedProject\?\.shared\);/);
});
