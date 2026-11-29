import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useToast } from './useToast';

describe('useToast', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a toast and expires it after the duration', () => {
    const onExpire = vi.fn();
    const { result } = renderHook(() => useToast());
    act(() => result.current.show('Note archived', { onExpire, duration: 1000 }));
    expect(result.current.toast?.message).toBe('Note archived');

    act(() => vi.advanceTimersByTime(999));
    expect(result.current.toast).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.toast).toBeNull();
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it('replaces the current toast without expiring the old one', () => {
    const firstExpire = vi.fn();
    const { result } = renderHook(() => useToast());
    act(() => result.current.show('first', { onExpire: firstExpire }));
    act(() => result.current.show('second'));
    expect(result.current.toast?.message).toBe('second');
    act(() => vi.advanceTimersByTime(10_000));
    expect(firstExpire).not.toHaveBeenCalled();
    expect(result.current.toast).toBeNull();
  });

  it('dismiss(true) runs undo, dismiss(false) does not, and neither expires', () => {
    const onUndo = vi.fn();
    const onExpire = vi.fn();
    const { result } = renderHook(() => useToast());

    act(() => result.current.show('trashed', { onUndo, onExpire }));
    act(() => result.current.dismiss(false));
    expect(result.current.toast).toBeNull();
    expect(onUndo).not.toHaveBeenCalled();

    act(() => result.current.show('trashed', { onUndo, onExpire }));
    act(() => result.current.dismiss(true));
    expect(onUndo).toHaveBeenCalledOnce();

    act(() => vi.advanceTimersByTime(10_000));
    expect(onExpire).not.toHaveBeenCalled();
  });
});
