import { create } from "zustand";

// Whether the Backline AI panel is open, and a request waiting to be put in its box.
// Buttons anywhere (a ticket, a comment, the project rail) use `ask`; nothing is sent
// until the member presses Send.
interface AssistantStore {
  open: boolean;
  prompt: string | null;
  ask: (prompt?: string) => void;
  toggle: () => void;
  close: () => void;
  takePrompt: () => void;
}

export const useAssistantStore = create<AssistantStore>((set) => ({
  open: false,
  prompt: null,
  ask: (prompt) => set({ open: true, prompt: prompt ?? null }),
  toggle: () => set((state) => ({ open: !state.open, prompt: null })),
  close: () => set({ open: false, prompt: null }),
  takePrompt: () => set({ prompt: null }),
}));
