import { describe, expect, it, vi } from 'vitest';
import { createRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BlockEditor, type AddBlockFn } from './BlockEditor';
import type { NoteBlock } from '../types';

function Harness({
  initial,
  onChange,
  onAddBlockReady,
  autoFocusFirstText,
}: {
  initial: NoteBlock[];
  onChange?: (blocks: NoteBlock[]) => void;
  onAddBlockReady?: (fn: AddBlockFn) => void;
  autoFocusFirstText?: boolean;
}) {
  const [blocks, setBlocks] = useState(initial);
  const activeTextBlockRef = createRef<HTMLDivElement | null>() as React.MutableRefObject<HTMLDivElement | null>;
  return (
    <BlockEditor
      blocks={blocks}
      onChange={(next) => {
        setBlocks(next);
        onChange?.(next);
      }}
      activeTextBlockRef={activeTextBlockRef}
      placeholder="Take a note…"
      onAddBlockReady={onAddBlockReady}
      autoFocusFirstText={autoFocusFirstText}
    />
  );
}

const editors = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLDivElement>('[contenteditable]'));

describe('BlockEditor', () => {
  it('renders text and checklist blocks in order, sanitizing stored HTML', () => {
    const { container } = render(
      <Harness
        initial={[
          { id: 't', type: 'text', html: '<b>hi</b><script>alert(1)</script>' },
          { id: 'c', type: 'checklist', items: [{ id: 'i', text: 'milk', checked: false }] },
        ]}
      />,
    );
    const [text] = editors(container);
    expect(text.innerHTML).toBe('<b>hi</b>');
    expect(text.dataset.blockId).toBe('t');
    expect(text).toHaveAttribute('data-placeholder', 'Take a note…');
    expect(screen.getByDisplayValue('milk')).toBeInTheDocument();
  });

  it('reports text edits for the right block', () => {
    const onChange = vi.fn();
    const { container } = render(
      <Harness
        initial={[
          { id: 't1', type: 'text', html: 'a' },
          { id: 't2', type: 'text', html: 'b' },
        ]}
        onChange={onChange}
      />,
    );
    const second = editors(container)[1];
    second.innerHTML = 'b edited';
    fireEvent.input(second);
    expect(onChange).toHaveBeenLastCalledWith([
      { id: 't1', type: 'text', html: 'a' },
      { id: 't2', type: 'text', html: 'b edited' },
    ]);
  });

  it('has no section remove button for a single block', () => {
    render(<Harness initial={[{ id: 't', type: 'text', html: '' }]} />);
    expect(screen.queryByTitle('Remove section')).not.toBeInTheDocument();
  });

  it('removes a section when there is more than one', async () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={[
          { id: 't', type: 'text', html: 'keep' },
          { id: 'c', type: 'checklist', items: [] },
        ]}
        onChange={onChange}
      />,
    );
    const buttons = screen.getAllByTitle('Remove section');
    expect(buttons).toHaveLength(2);
    await userEvent.click(buttons[1]);
    expect(onChange).toHaveBeenLastCalledWith([{ id: 't', type: 'text', html: 'keep' }]);
    expect(screen.queryByTitle('Remove section')).not.toBeInTheDocument();
  });

  it('hands the caller an addBlock that appends sections and focuses new text', () => {
    let addBlock: AddBlockFn | undefined;
    const onChange = vi.fn();
    const { container } = render(
      <Harness
        initial={[{ id: 't', type: 'text', html: 'x' }]}
        onChange={onChange}
        onAddBlockReady={(fn) => {
          addBlock = fn;
        }}
      />,
    );

    expect(addBlock).toBeDefined();

    act(() => addBlock!('checklist'));
    expect(onChange.mock.lastCall![0]).toMatchObject([{ id: 't' }, { type: 'checklist', items: [] }]);
    expect(screen.getByText('+ Add item')).toBeInTheDocument();

    // A stale closure would append onto the original one-block array and drop the checklist.
    act(() => addBlock!('text'));
    const blocks = onChange.mock.lastCall![0] as NoteBlock[];
    expect(blocks.map((b) => b.type)).toEqual(['text', 'checklist', 'text']);
    expect(editors(container)[1]).toHaveFocus();
  });

  it('autofocuses an empty first text block when asked', () => {
    const { container } = render(<Harness initial={[{ id: 't', type: 'text', html: '' }]} autoFocusFirstText />);
    expect(editors(container)[0]).toHaveFocus();
  });
});
