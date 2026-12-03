import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, renderHook } from '@testing-library/react';
import { useHotkeys, type HotkeyHandlers } from './useHotkeys';

function makeHandlers(): HotkeyHandlers {
  return {
    focusSearch: vi.fn(),
    newNote: vi.fn(),
    newChecklist: vi.fn(),
    goNotes: vi.fn(),
    goArchive: vi.fn(),
    goTrash: vi.fn(),
    openHelp: vi.fn(),
  };
}

const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, ...init });

describe('useHotkeys', () => {
  let h: HotkeyHandlers;
  beforeEach(() => {
    h = makeHandlers();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('maps single keys to their handlers', () => {
    renderHook(() => useHotkeys(h, true));
    press('/');
    press('s');
    press('c');
    press('l');
    press('?');
    expect(h.focusSearch).toHaveBeenCalledTimes(2);
    expect(h.newNote).toHaveBeenCalledOnce();
    expect(h.newChecklist).toHaveBeenCalledOnce();
    expect(h.openHelp).toHaveBeenCalledOnce();
  });

  it('prevents "/" from being typed into the search box it focuses', () => {
    renderHook(() => useHotkeys(h, true));
    const notCancelled = press('/');
    expect(notCancelled).toBe(false);
  });

  it('handles g-prefixed navigation sequences', () => {
    renderHook(() => useHotkeys(h, true));
    press('g');
    press('n');
    press('g');
    press('a');
    press('g');
    press('t');
    expect(h.goNotes).toHaveBeenCalledOnce();
    expect(h.goArchive).toHaveBeenCalledOnce();
    expect(h.goTrash).toHaveBeenCalledOnce();
    // The key after "g" is consumed by the sequence, not treated as a fresh shortcut.
    press('g');
    press('c');
    expect(h.newNote).not.toHaveBeenCalled();
  });

  it('drops a pending "g" after a second', () => {
    vi.useFakeTimers();
    renderHook(() => useHotkeys(h, true));
    press('g');
    vi.advanceTimersByTime(1001);
    press('n');
    expect(h.goNotes).not.toHaveBeenCalled();
  });

  it('ignores keys with modifiers held', () => {
    renderHook(() => useHotkeys(h, true));
    press('c', { ctrlKey: true });
    press('c', { metaKey: true });
    press('c', { altKey: true });
    expect(h.newNote).not.toHaveBeenCalled();
  });

  it('ignores keys typed into fields, editors and modals', () => {
    renderHook(() => useHotkeys(h, true));
    document.body.innerHTML = `
      <input id="i" /><textarea id="t"></textarea><div id="ce" contenteditable="true"></div>
      <div class="flip-modal"><button id="b">x</button></div>`;
    for (const id of ['i', 't', 'b']) press('c', {}, document.getElementById(id)!);
    const ce = document.getElementById('ce')!;
    // jsdom doesn't derive isContentEditable from the attribute.
    Object.defineProperty(ce, 'isContentEditable', { value: true });
    press('c', {}, ce);
    expect(h.newNote).not.toHaveBeenCalled();
  });

  it('does nothing while disabled, and detaches on unmount', () => {
    const { rerender, unmount } = renderHook(({ on }) => useHotkeys(h, on), { initialProps: { on: false } });
    press('c');
    expect(h.newNote).not.toHaveBeenCalled();
    rerender({ on: true });
    press('c');
    expect(h.newNote).toHaveBeenCalledOnce();
    unmount();
    press('c');
    expect(h.newNote).toHaveBeenCalledOnce();
  });
});
