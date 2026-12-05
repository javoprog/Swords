/**
 * The two camera modes, cycled with V: first-person (the game: a lens in the helm) and
 * over-the-shoulder (to see yourself fight).
 */
export const CAMERA_MODES = Object.freeze([
  Object.freeze({ id: 'firstPerson', label: 'First-person' }),
  Object.freeze({ id: 'shoulder', label: 'Over-the-shoulder' }),
]);

/** The mode after `id` (V). Unknown ids fall back to first-person. */
export function nextCameraMode(id) {
  const i = CAMERA_MODES.findIndex((m) => m.id === id);
  return CAMERA_MODES[(i + 1) % CAMERA_MODES.length];
}
