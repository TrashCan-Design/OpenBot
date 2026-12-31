import type { Routine, RoutineRun } from "./routines.ts";
import { cloneSchedule } from "./routine-schedules.ts";
import { cloneAttachments } from "./routine-attachments.ts";

export function cloneRoutine(routine: Routine): Routine {
  return {
    ...routine,
    schedule: cloneSchedule(routine.schedule),
    attachments: cloneAttachments(routine.attachments),
  };
}

export function cloneRun(run: RoutineRun): RoutineRun {
  return {
    ...run,
    attachments: cloneAttachments(run.attachments),
    denials: run.denials ? [...run.denials] : undefined,
  };
}
