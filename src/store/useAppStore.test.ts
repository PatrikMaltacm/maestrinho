import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from './useAppStore';

describe('useAppStore', () => {
  beforeEach(() => {
    useAppStore.setState({ appName: 'maestrinho', isReady: true });
  });

  it('expoe estado inicial padrao', () => {
    const state = useAppStore.getState();

    expect(state.appName).toBe('maestrinho');
    expect(state.isReady).toBe(true);
  });

  it('atualiza o estado de prontidao', () => {
    useAppStore.getState().setReady(false);

    expect(useAppStore.getState().isReady).toBe(false);
  });
});
