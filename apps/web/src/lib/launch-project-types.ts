// What a new project can be at the first launch (TDR-0247). Web app and mobile app
// reviews come with the second; projects already created as either keep working.
export const LAUNCH_PROJECT_KINDS = ["website", "image", "pdf"] as const;
export type LaunchProjectKind = (typeof LAUNCH_PROJECT_KINDS)[number];

export function isLaunchProjectKind(kind: string | undefined): kind is LaunchProjectKind {
  return (LAUNCH_PROJECT_KINDS as readonly string[]).includes(kind ?? "");
}
