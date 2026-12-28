// Keep edits local to the question, just like the reply text and decision.
// Only the normal reply form can send the draft.
const revisionImages = (() => {
  const drafts = new Map();
  const editors = new WeakMap();

  function bind(form, choices, field, questionId) {
    const decision = choices.querySelector('input[value="request_changes"]');
    const badge = document.createElement("div");
    badge.className = "revision-draft";
    const change = document.createElement("button");
    change.type = "button";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "外す";
    remove.setAttribute("aria-label", "修正の書き込みを外す");
    badge.append(change, remove);
    function render() {
      const draft = drafts.get(questionId);
      if (!draft) return badge.remove();
      change.innerHTML = actionIcons.edit;
      change.append(imageEditor.summary(draft.marks) + " · " + draft.name);
      change.title = "書き込みを編集";
      choices.append(badge);
    }
    function edit(file, parent) {
      const previous = drafts.get(questionId);
      const replace = previous && previous.attachmentId !== file.id;
      const notes = previous?.notes || imageEditor.notes();
      notes.read(field);
      imageEditor.open({
        source:url(form.dataset.task, file.id), name:file.name,
        history:replace ? null : previous?.history,
        notice:replace ? "反映すると前の画像を差し替え" : "",
        apply({ marks, history }) {
          if (!choices.isConnected || choices.disabled || field.readOnly) return false;
          notes.update(field, [history]);
          if (history.steps.length) drafts.set(questionId, { attachmentId:file.id, name:file.name, marks, history, notes });
          else drafts.delete(questionId);
          decision.checked = true;
          decision.dispatchEvent(new Event("change", { bubbles:true }));
          render();
          parent?.close();
          requestAnimationFrame(() => {
            if (document.activeElement === field) return;
            (change.isConnected ? change : decision).focus({ preventScroll:true });
          });
        },
      });
    }
    change.onclick = () => {
      const draft = drafts.get(questionId);
      edit({ ...draft, id: draft.attachmentId });
    };
    choices.addEventListener("change", event => {
      if (event.target.name !== "reviewDecision") return;
      const draft = drafts.get(questionId);
      if (draft) draft.notes.update(field, decision.checked ? [draft.history] : [], { restore:true });
    });
    remove.onclick = () => {
      drafts.get(questionId)?.notes.update(field, []);
      drafts.delete(questionId);
      render();
      decision.focus();
    };
    editors.set(form, { edit, choices });
    render();
  }

  function url(taskId, attachmentId) {
    return "/api/tasks/" + encodeURIComponent(taskId) + "/attachments/" + encodeURIComponent(attachmentId);
  }

  return {
    bind,
    canEdit(form) {
      const choices = editors.get(form)?.choices;
      return choices?.isConnected && !choices.disabled;
    },
    edit: (form, file, parent) => editors.get(form).edit(file, parent),
    view: (taskId, image) => imageEditor.open({
      source:url(taskId, image.attachmentId), name:image.name + " · " + formatTime(image.submittedAt) + " 提出", saved:image.marks,
    }),
    payload(questionId) {
      const draft = drafts.get(questionId);
      return draft ? { revisionImage: { attachmentId: draft.attachmentId, marks: draft.marks } } : {};
    },
    clear: questionId => drafts.delete(questionId),
  };
})();
