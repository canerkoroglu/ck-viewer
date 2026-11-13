import type { Handler } from '@shared/rpc'

/** AI handlers for faces (called by Core over MessagePort). */
export const handlers: Record<string, Handler> = {}

export function init(): void {}
