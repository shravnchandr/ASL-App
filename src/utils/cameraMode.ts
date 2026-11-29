/** The camera page's two modes. 'phrases' is the internal id of sign mode
 * (shown as "Signs"; see CameraPage's MODES). */
export type CameraMode = 'letters' | 'phrases';

/** ?mode=signs (and the older ?mode=phrases, in links shared before the rename)
 * opens sign mode directly; anything else opens Letters */
export function modeFromSearch(search: string): CameraMode {
    const mode = new URLSearchParams(search).get('mode');
    return mode === 'signs' || mode === 'phrases' ? 'phrases' : 'letters';
}
