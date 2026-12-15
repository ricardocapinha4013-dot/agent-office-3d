import { describe, expect, it } from 'vitest';
import { dbAgentId, parseReport } from './AgentWork.tsx';

describe('AgentWork', () => {
  it('reads the agent id from a database session id', () => {
    expect(dbAgentId('db-gustavo')).toBe('gustavo');
    expect(dbAgentId('demo-gustavo')).toBeNull();
  });

  it('turns a plain-text report into headings, lists and paragraphs', () => {
    const blocks = parseReport('RELATÓRIO — BTC\n\nConclusão: descida.\n\n- um\n- dois\n\nALERTA\nCuidado com as ações.');
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'para', 'list', 'heading', 'para']);
    expect(blocks[2]).toEqual({ kind: 'list', items: ['um', 'dois'] });
  });
});
