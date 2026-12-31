import type { Routine, RoutineRun } from "./routines.ts";
import { cloneSchedule } from "./routine-schedules.ts";
import { cloneAttachments } from "./routine-attachments.ts";

export function cloneRoutine(routine: Routine): Routine {
  return {
    ...routine,
    ...(routine.execution ? { execution: { ...routine.execution } } : {}),
    schedule: cloneSchedule(routine.schedule),
    attachments: cloneAttachments(routine.attachments),
  };
}

export function cloneRun(run: RoutineRun): RoutineRun {
  return {
    ...run,
    ...(run.execution ? { execution: { ...run.execution } } : {}),
    attachments: cloneAttachments(run.attachments),
    denials: run.denials ? [...run.denials] : undefined,
  };
}
