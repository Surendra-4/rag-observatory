/** Icons only the map needs. */

import { icon } from "@/components/ui/icon";

export const WholeIcon = icon(<path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3" />);
export const TargetIcon = icon(<><circle cx="12" cy="12" r="6.5" /><circle cx="12" cy="12" r="1.5" fill="currentColor" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" /></>);
export const PlayIcon = icon(<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />);
export const PauseIcon = icon(<path d="M9 5v14M15 5v14" strokeWidth={3} />);
export const StepIcon = icon(<path d="M6 6v12l8-6zM18 6v12" />);
