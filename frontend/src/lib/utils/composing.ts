/**
 * Whether a key belongs to a word that is still being put together (pinyin, kana, Hangul), such as the Enter that chooses it.
 * Safari closes the word first and sends that Enter afterwards, as an ordinary key: only the old code 229 still says what it was.
 */
export const composing = (e: React.KeyboardEvent): boolean => e.nativeEvent.isComposing || e.keyCode === 229;
