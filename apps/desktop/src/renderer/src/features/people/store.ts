import { create } from 'zustand'

/** UI state shared by the inspector People panel and the viewer face overlay. */
interface FaceUi {
  /** Viewer face boxes visible (Shift+F). */
  boxes: boolean
  /** Face hovered in the inspector → highlighted in the viewer. */
  hover: number | null
  /** Viewer draw-a-box mode for adding a missing face. */
  drawing: boolean
  set(p: Partial<Pick<FaceUi, 'boxes' | 'hover' | 'drawing'>>): void
}

export const useFaceUi = create<FaceUi>((set) => ({
  boxes: localStorage.getItem('ck.faceBoxes') === '1',
  hover: null,
  drawing: false,
  set: (p) => {
    if (p.boxes !== undefined) localStorage.setItem('ck.faceBoxes', p.boxes ? '1' : '0')
    set(p)
  }
}))
