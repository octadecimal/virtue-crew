// The shown setup steps, by the step number stored for the member. The server and older Android
// apps keep the stored numbers, so 3 (once "How your free time works") has no screen of its own.
export const setupStepIds = [1, 'crewCode', 2, 4, 5, 6, 7, 8] as const;

export function shownSetupStep(storedStep: number, atCrewCode: boolean) {
  const id = atCrewCode ? 'crewCode' : storedStep === 3 ? 4 : storedStep;
  return Math.max(0, setupStepIds.findIndex(step => step === id));
}
