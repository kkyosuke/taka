export default {
  files: {
    model:"public/live/model.js", detail:"public/live/detail.js",
    panel:"src/app/account/plan-panel.tsx", work:"public/live/collaboration.js",
    ask:"public/live/hayate.js",
  },
  cases: [
    ["model",'button.type = "button";\n  button.className = "dialog-dismiss"', 'button.type = "submit";\n  button.className = "dialog-dismiss"'],
    ["detail","dismiss.disabled = cancel.disabled = true","cancel.disabled = true"],
    ["panel","disabled={saving || portalOpening} close=","disabled={saving} close="],
    ["work","addDialogDismiss(guard, () => edit.click()", "addDialogDismiss(guard, () => discard.click()"],
    ["ask","addDialogDismiss(dialog, () => skip.click()", "addDialogDismiss(dialog, () => add.click()"],
  ],
};
