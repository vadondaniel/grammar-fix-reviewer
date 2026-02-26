import { create } from "zustand";
import type { Decision, ReviewSession } from "../types";

interface ReviewStore {
  session: ReviewSession | null;
  currentChangeIndex: number;
  showWhitespaceChanges: boolean;
  setSession: (session: ReviewSession | null) => void;
  setDecision: (changeId: string, decision: Decision) => void;
  setDecisions: (changeIds: string[], decision: Decision) => void;
  setCurrentChangeIndex: (index: number) => void;
  moveToNext: () => void;
  moveToPrevious: () => void;
  setShowWhitespaceChanges: (show: boolean) => void;
  setAllUndecidedTo: (decision: Exclude<Decision, "undecided">) => void;
}

function withUpdatedTimestamp(session: ReviewSession): ReviewSession {
  return {
    ...session,
    updatedAt: new Date().toISOString(),
  };
}

export const useReviewStore = create<ReviewStore>((set, get) => ({
  session: null,
  currentChangeIndex: 0,
  showWhitespaceChanges: false,
  setSession: (session) => set({ session, currentChangeIndex: 0 }),
  setDecision: (changeId, decision) =>
    set((state) => {
      if (!state.session) {
        return state;
      }
      return {
        session: withUpdatedTimestamp({
          ...state.session,
          decisions: {
            ...state.session.decisions,
            [changeId]: decision,
          },
        }),
      };
    }),
  setDecisions: (changeIds, decision) =>
    set((state) => {
      if (!state.session || changeIds.length === 0) {
        return state;
      }
      const nextDecisions = { ...state.session.decisions };
      changeIds.forEach((changeId) => {
        nextDecisions[changeId] = decision;
      });
      return {
        session: withUpdatedTimestamp({
          ...state.session,
          decisions: nextDecisions,
        }),
      };
    }),
  setCurrentChangeIndex: (index) => {
    const session = get().session;
    if (!session) {
      set({ currentChangeIndex: 0 });
      return;
    }
    const bounded = Math.max(0, Math.min(index, Math.max(0, session.changes.length - 1)));
    set({ currentChangeIndex: bounded });
  },
  moveToNext: () =>
    set((state) => {
      if (!state.session) {
        return state;
      }
      return {
        currentChangeIndex: Math.min(state.currentChangeIndex + 1, state.session.changes.length - 1),
      };
    }),
  moveToPrevious: () =>
    set((state) => ({
      currentChangeIndex: Math.max(state.currentChangeIndex - 1, 0),
    })),
  setShowWhitespaceChanges: (showWhitespaceChanges) => set({ showWhitespaceChanges }),
  setAllUndecidedTo: (decision) =>
    set((state) => {
      if (!state.session) {
        return state;
      }
      const nextDecisions = { ...state.session.decisions };
      Object.entries(nextDecisions).forEach(([changeId, current]) => {
        if (current === "undecided") {
          nextDecisions[changeId] = decision;
        }
      });
      return {
        session: withUpdatedTimestamp({
          ...state.session,
          decisions: nextDecisions,
        }),
      };
    }),
}));
