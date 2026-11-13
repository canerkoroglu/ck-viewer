import type { Handler } from '@shared/rpc'

/** AI handlers for clip (called by Core over MessagePort). */
export const handlers: Record<string, Handler> = {}

export function init(): void {}
