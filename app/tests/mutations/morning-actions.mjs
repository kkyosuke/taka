export default {
  files: { model: "public/live/model.js" },
  cases: [
    ["model", "row.ownerTodo && row.raw.assignedToMe &&", "row.ownerTodo &&"],
    ["model", "!board || board !== data?.boardId ||", "!board ||"],
    ["model", "n.assignmentVersion === item.assignmentVersion &&", ""],
    ["model", "n.eventId === item.eventId))", "true))"],
  ],
};
