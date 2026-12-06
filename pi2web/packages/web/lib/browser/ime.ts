// Keys an input method keeps: while a composition (a Pinyin candidate, a kana
// conversion) is open, Enter and Escape belong to it, not to the field's own
// handling. `isComposing` in Chrome and Firefox; Safari reports the
// composition's last key with keyCode 229 instead.

/** A React or DOM keyboard event, as far as composition goes. */
export interface CompositionKeyEvent {
  keyCode?: number;
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean };
}

export function isImeKey(event: CompositionKeyEvent): boolean {
  return event.isComposing === true || event.nativeEvent?.isComposing === true || event.keyCode === 229;
}
