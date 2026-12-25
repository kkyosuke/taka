export default {
  files: {
    "todoBoardCss": "public/live/board.css",
  },
  cases: [
    ["todoBoardCss", "#cards:has(> .card > :is(.artifact-open, .todo-downstream, .todo-context-slot)) > .card {\n    grid-row: span 5;\n  }", "#cards:has(> .card > :is(.artifact-open, .todo-downstream, .todo-context-slot)) > .card {\n    grid-row: span 4;\n  }"],
    ["todoBoardCss", "#cards:has(> .card > .artifact-open):has(> .card > .todo-context-slot) > .card,\n  #cards:has(> .card > .todo-downstream):has(> .card > .todo-context-slot) > .card {\n    grid-row: span 6;\n  }", "#cards:has(> .card > .todo-downstream):has(> .card > .todo-context-slot) > .card {\n    grid-row: span 6;\n  }"],
    ["todoBoardCss", "#cards:has(> .card > .artifact-open):has(> .card > .todo-downstream):has(> .card > .todo-context-slot) > .card {\n    grid-row: span 7;\n  }", "#cards:has(> .card > .artifact-open):has(> .card > .todo-downstream):has(> .card > .todo-context-slot) > .card {\n    grid-row: span 6;\n  }"],
    ["todoBoardCss", "#cards:has(> .card > :is(.artifact-open, .todo-downstream)) > .card > .card-response {\n    grid-row: 5;\n  }", "#cards:has(> .card > :is(.artifact-open, .todo-downstream)) > .card > .card-response {\n    grid-row: 4;\n  }"],
    ["todoBoardCss", "#cards:has(> .card > .artifact-open):has(> .card > .todo-downstream) > .card > .card-response {\n    grid-row: 6;\n  }", "#cards:has(> .card > .artifact-open):has(> .card > .todo-downstream) > .card > .card-response {\n    grid-row: 5;\n  }"],
    ["todoBoardCss", "#cards:has(> .card > :is(.artifact-open, .todo-downstream)):has(> .card > .todo-context-slot) > .card > .todo-context-slot {\n    grid-row: 6;\n  }", "#cards:has(> .card > :is(.artifact-open, .todo-downstream)):has(> .card > .todo-context-slot) > .card > .todo-context-slot {\n    grid-row: 5;\n  }"],
    ["todoBoardCss", "#cards:has(> .card > .artifact-open):has(> .card > .todo-downstream):has(> .card > .todo-context-slot) > .card > .todo-context-slot {\n    grid-row: 7;\n  }", "#cards:has(> .card > .artifact-open):has(> .card > .todo-downstream):has(> .card > .todo-context-slot) > .card > .todo-context-slot {\n    grid-row: 6;\n  }"],
  ],
};
