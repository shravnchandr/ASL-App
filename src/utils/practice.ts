const PRACTICE_WORDS_KEY = 'asl_practice_words';

/**
 * Hand a list of library sign keys to the Learn page and return the URL that
 * starts a practice session on them (LearnPage reads and clears the list).
 */
export function practiceUrl(words: string[]): string {
    try {
        sessionStorage.setItem(PRACTICE_WORDS_KEY, JSON.stringify(words));
    } catch {
        // Storage blocked: Learn opens without a practice session
    }
    return '/learn?practice=1';
}
