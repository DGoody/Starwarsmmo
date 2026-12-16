import type { ServerEvent } from '@swmmo/shared';

export interface GameEvent {
  characterId: number;
  event: ServerEvent;
}

/** Events are collected inside a transaction and only emitted after it commits. */
export interface EventBus {
  emit(events: GameEvent[]): void;
}

export const nullBus: EventBus = { emit: () => undefined };

/** In-process fan-out to connected sockets, keyed by character. */
export class Hub implements EventBus {
  private sockets = new Map<number, Set<(msg: string) => void>>();
  subscribe(characterId: number, send: (msg: string) => void): () => void {
    const set = this.sockets.get(characterId) ?? new Set();
    set.add(send);
    this.sockets.set(characterId, set);
    return () => {
      set.delete(send);
      if (set.size === 0) this.sockets.delete(characterId);
    };
  }
  emit(events: GameEvent[]): void {
    for (const { characterId, event } of events) {
      const msg = JSON.stringify(event);
      for (const send of this.sockets.get(characterId) ?? []) send(msg);
    }
  }
}
