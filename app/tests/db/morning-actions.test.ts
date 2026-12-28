import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("朝の操作は現在の本人Todo・通知だけに限定し、古い担当版・通知・別ボードでは書き込まない", async () => {
  const source = readFileSync("public/live/model.js", "utf8");
  const own = { id:"mine", assignedToMe:true, assignmentVersion:2 };
  const tasks = [own, {...own,id:"other",assignedToMe:false}, {...own,id:"shared",sharedProject:true},
    {...own,id:"paused",paused:true}, {...own,id:"draft"}, {...own,id:"review"}];
  const notice = { taskId:"mine", kind:"stalled", eventId:"e1" };
  const calls: string[] = [];
  const { morningItems, saveMorningItem } = runInNewContext(
    source.slice(source.indexOf("  function morningItems()"),source.indexOf("  async function acknowledgeNotice(")) +
    "\n({ morningItems, saveMorningItem })", {
      data:{boardId:"a",tasks}, sending:false, boardRefreshFailed:false,
      drafts:new Map([["owner:draft","下書き"]]),
      questions:tasks.map(raw=>({raw, id:raw.id, ownerTodo:raw.id!=="review"})),
      notices:[notice,{...notice,kind:"instruction_proposal"},{...notice,taskId:"shared"}],
      api:async (path:string)=>calls.push(path), removeReadNotice:()=>{}, syncAfterSave:async()=>{},
    });
  const items = morningItems();
  assert.deepEqual(Array.from(items, (item:{kind:string;id:string})=>item.kind+":"+item.id),
    ["owner:mine","stalled:mine"]);
  await assert.rejects(saveMorningItem("b",items[0]), /開き直して/);
  own.assignmentVersion++;
  notice.eventId="e2";
  for (const item of items) await assert.rejects(saveMorningItem("a",item), /開き直して/);
  assert.deepEqual(calls,[]);
  for (const item of morningItems()) await saveMorningItem("a",item);
  assert.deepEqual(calls,["mine/owner-complete","todo-notices"]);
});
