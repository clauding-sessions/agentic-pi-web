// The PC level of the sidebar (T12.4/2): a remote PC's folders sit together
// under one header row for the PC, at the place its first folder has in the
// groups' order; their own order among themselves stays. Groups of this
// machine keep their places.
import type { SidebarDevice, SidebarProject } from "./types";

export type GroupSegment = { project: SidebarProject } | { device: SidebarDevice; projects: SidebarProject[] };

export function deviceSegments(projects: readonly SidebarProject[]): GroupSegment[] {
  const segments: GroupSegment[] = [];
  const byDevice = new Map<string, SidebarProject[]>();
  for (const project of projects) {
    const device = project.device;
    if (!device) {
      segments.push({ project });
      continue;
    }
    const folders = byDevice.get(device.id);
    if (folders) {
      folders.push(project);
      continue;
    }
    const first = [project];
    byDevice.set(device.id, first);
    segments.push({ device, projects: first });
  }
  return segments;
}

/** A PC's header is open unless this browser folded it. */
export function isDeviceExpanded(device: SidebarDevice, collapsed: ReadonlySet<string> | undefined): boolean {
  return !(collapsed?.has(device.id) ?? false);
}
