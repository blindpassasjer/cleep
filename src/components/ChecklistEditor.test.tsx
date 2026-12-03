import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChecklistEditor } from './ChecklistEditor';
import type { ChecklistItem } from '../types';

/** Holds the items in state like the real callers do, and reports each change. */
function Harness({ initial, onChange }: { initial: ChecklistItem[]; onChange?: (items: ChecklistItem[]) => void }) {
  const [items, setItems] = useState(initial);
  return (
    <ChecklistEditor
      items={items}
      onChange={(next) => {
        setItems(next);
        onChange?.(next);
      }}
      autoFocusLast
    />
  );
}

const textboxes = () => screen.getAllByRole('combobox') as HTMLInputElement[];

describe('ChecklistEditor', () => {
  it('renders unchecked items before checked ones', () => {
    render(
      <Harness
        initial={[
          { id: 'a', text: 'done', checked: true },
          { id: 'b', text: 'todo', checked: false },
        ]}
      />,
    );
    expect(textboxes().map((i) => i.value)).toEqual(['todo', 'done']);
  });

  it('ticking an item moves it to the bottom without reordering the stored items', async () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={[
          { id: 'a', text: 'eggs', checked: false },
          { id: 'b', text: 'milk', checked: false },
        ]}
        onChange={onChange}
      />,
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'eggs' }));
    expect(onChange).toHaveBeenLastCalledWith([
      { id: 'a', text: 'eggs', checked: true },
      { id: 'b', text: 'milk', checked: false },
    ]);
    expect(textboxes().map((i) => i.value)).toEqual(['milk', 'eggs']);
    expect(screen.getByRole('checkbox', { name: 'eggs' })).toBeChecked();
  });

  it('Enter adds a new item and focuses it', async () => {
    render(<Harness initial={[{ id: 'a', text: 'eggs', checked: false }]} />);
    await userEvent.click(textboxes()[0]);
    await userEvent.keyboard('{Enter}');
    expect(textboxes()).toHaveLength(2);
    expect(textboxes()[1]).toHaveFocus();
    await userEvent.keyboard('bread');
    expect(textboxes()[1]).toHaveValue('bread');
  });

  it('Backspace on an empty item removes it and focuses the previous one', async () => {
    render(
      <Harness
        initial={[
          { id: 'a', text: 'eggs', checked: false },
          { id: 'b', text: '', checked: false },
        ]}
      />,
    );
    await userEvent.click(textboxes()[1]);
    await userEvent.keyboard('{Backspace}');
    expect(textboxes()).toHaveLength(1);
    expect(textboxes()[0]).toHaveFocus();
  });

  it('the remove button deletes an item', async () => {
    const onChange = vi.fn();
    render(<Harness initial={[{ id: 'a', text: 'eggs', checked: false }]} onChange={onChange} />);
    await userEvent.click(screen.getByTitle('Remove item'));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('offers to bring back a completed item instead of duplicating it', async () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={[
          { id: 'a', text: 'Tomatoes 8x', checked: true },
          { id: 'b', text: '', checked: false },
        ]}
        onChange={onChange}
      />,
    );
    const input = textboxes()[0];
    await userEvent.click(input);
    await userEvent.keyboard('toma');
    const listbox = screen.getByRole('listbox');
    expect(within(listbox).getByRole('option')).toHaveTextContent('Tomatoes 8x');

    await userEvent.keyboard('{Enter}');
    // The typed row is dropped and the completed item is un-checked in place.
    expect(onChange).toHaveBeenLastCalledWith([{ id: 'a', text: 'Tomatoes 8x', checked: false }]);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('Escape hides the suggestions', async () => {
    render(
      <Harness
        initial={[
          { id: 'a', text: 'Tomatoes', checked: true },
          { id: 'b', text: '', checked: false },
        ]}
      />,
    );
    await userEvent.click(textboxes()[0]);
    await userEvent.keyboard('tom');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
