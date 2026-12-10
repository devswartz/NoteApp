// "taskLink": an inline chip pointing at a task by id (docs/design/task-model.md §1, §3: "Copy link"). It shows the
// task's live title and a tick box, and adds no placement: the task stays on its own page (one placement per task).
// Paste a "Copy link" into a note to make one. Clicking the title opens the task; the box completes it.
// Older apps that don't know the node keep it in the document (native: an unknown node; the server leaves it alone).
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { toggleTask, ui, useStore } from '../store.ts';
import { lookupTask } from '../store/tasks.ts';
import { useAnyTask } from '../components/sharing/sharedPages.ts';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    taskLink: {
      /** Insert link chips for these tasks at the selection. */
      insertTaskLinks: (taskIds: string[]) => ReturnType;
    };
  }
}

const label = (id: string) => {
  const t = lookupTask(id);
  return t ? `${t.status === 'done' ? '☑' : '☐'} ${t.title || 'Untitled task'}` : '☐ Task';
};

export const TaskLink = Node.create({
  name: 'taskLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      taskId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-task-id'),
        renderHTML: (a) => ({ 'data-task-id': a.taskId }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-type="task-link"]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'task-link', class: 'task-link' }), label(node.attrs.taskId as string)];
  },
  renderMarkdown(node) {
    return label(node.attrs?.taskId as string);
  },
  renderText({ node }) {
    return label(node.attrs.taskId as string);
  },
  addNodeView() {
    return ReactNodeViewRenderer(TaskLinkView, { as: 'span' });
  },
  addCommands() {
    return {
      insertTaskLinks:
        (taskIds) =>
        ({ commands }) =>
          commands.insertContent(taskIds.flatMap((taskId, i) => [...(i ? [{ type: 'text', text: ' ' }] : []), { type: this.name, attrs: { taskId } }]).concat([{ type: 'text', text: ' ' }])),
    };
  },
});

function TaskLinkView({ node, selected }: ReactNodeViewProps) {
  const id = node.attrs.taskId as string;
  const task = useAnyTask(id);
  const loaded = useStore((s) => s.tasksLoaded);
  const done = task?.status === 'done';
  return (
    <NodeViewWrapper as="span" className={`task-link ${selected ? 'is-selected' : ''} ${task ? '' : 'is-missing'} ${done ? 'is-done' : ''}`} data-task-id={id}>
      <span contentEditable={false} className="task-link-inner">
        {task ? (
          <>
            <button
              type="button"
              role="checkbox"
              aria-checked={done}
              aria-label={done ? 'Mark as not done' : 'Complete task'}
              className={`task-link-check ${done ? 'is-done' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleTask(id);
              }}
            >
              <svg viewBox="0 0 16 16" width="9" height="9" aria-hidden>
                <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button type="button" className="task-link-title" title="Open task" onClick={() => ui.openTask(id)}>
              {task.title || 'Untitled task'}
            </button>
          </>
        ) : (
          <span className="task-link-title" title="This task was deleted or you can’t see it">
            {loaded ? 'Task unavailable' : '…'}
          </span>
        )}
      </span>
    </NodeViewWrapper>
  );
}
