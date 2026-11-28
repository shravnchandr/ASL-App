/**
 * Extra search words for the sign library, reviewed by hand (not generated at
 * runtime). Keys are library sign keys (metadata.json).
 *
 * - `same`: words with the same meaning, signed the same way in ASL. They give a
 *   normal match (mom → Mother). Some follow ASL rather than English: EAT and FOOD
 *   are one sign, so are NEED / MUST / SHOULD.
 * - `related`: words that are NOT this sign but where it is a useful place to
 *   look (dad → Family). They only appear under "Related in the library", never
 *   as a match: similar words are often opposites or siblings (dad is not mother).
 *
 * Rules (checked by signAliases.test.ts): lowercase, no duplicates, no word that is
 * itself a library sign, and no word listed as `same` for two signs or as both
 * `same` and `related`.
 */
export interface SignAliases {
    same?: readonly string[];
    related?: readonly string[];
}

export const SIGN_ALIASES: Readonly<Record<string, SignAliases>> = {
    // Feelings
    angry: { same: ['mad', 'furious'], related: ['upset', 'annoyed', 'frustrated'] },
    happy: { same: ['glad', 'joyful', 'cheerful'], related: ['smile', 'excited'] },
    sad: { same: ['unhappy'], related: ['cry', 'upset', 'depressed'] },
    scared: { same: ['afraid', 'frightened', 'fearful', 'terrified'], related: ['fear', 'nervous'] },
    tired: { same: ['exhausted', 'weary', 'fatigued'], related: ['sleepy'] },
    hungry: { same: ['starving', 'famished'] },
    thirsty: { same: ['parched'] },
    bad: { related: ['terrible', 'awful'] },  // their own ASL signs, like great / nice for good
    good: { related: ['great', 'nice', 'fine'] },
    sorry: { same: ['apologize', 'apology', 'apologies'] },

    // Greetings
    hello: { same: ['hi', 'hey', 'howdy'] },
    goodbye: { same: ['bye', 'farewell'] },
    thank_you: { same: ['thanks', 'thank', 'thx'] },
    yes: { same: ['yeah', 'yep', 'yup'] },

    // People
    mother: { same: ['mom', 'mum', 'mommy', 'mama'] },
    grandmother: { same: ['grandma', 'granny', 'nana'] },
    grandfather: { same: ['grandpa', 'granddad', 'grandad'] },
    friend: { same: ['buddy', 'pal'] },
    family: {
        related: ['dad', 'father', 'daddy', 'papa', 'brother', 'sister', 'parent', 'parents', 'son', 'daughter',
            'aunt', 'uncle', 'cousin', 'relatives', 'children', 'kids', 'baby', 'husband', 'wife'],
    },

    // Actions
    finished: { same: ['done', 'complete', 'completed', 'finish'] },
    food: { same: ['eat', 'ate'], related: ['meal', 'breakfast', 'lunch', 'dinner', 'snack'] },
    need: { same: ['must', 'should'] },
    learn: { related: ['study', 'teach', 'teacher'] },
    sleep: { same: ['asleep'], related: ['nap', 'bed'] },
    sit: { same: ['seated'], related: ['chair', 'seat'] },
    water: { related: ['drink'] },

    // Places and things
    bathroom: { same: ['restroom', 'toilet', 'washroom', 'lavatory', 'loo'] },
    car: { same: ['automobile', 'auto'], related: ['drive', 'vehicle', 'truck'] },
    phone: { same: ['telephone', 'cellphone', 'mobile'], related: ['call', 'text'] },
    house: { related: ['apartment'] },
    hospital: { related: ['doctor', 'nurse', 'sick', 'clinic'] },
    school: { related: ['college', 'university', 'class', 'student'] },
    book: { related: ['novel'] },

    // Time
    now: { same: ['currently'] },
    later: { same: ['afterward', 'afterwards'] },
    today: { related: ['tonight'] },

    // Month abbreviations
    january: { same: ['jan'] },
    february: { same: ['feb'] },
    march: { same: ['mar'] },
    april: { same: ['apr'] },
    june: { same: ['jun'] },
    july: { same: ['jul'] },
    august: { same: ['aug'] },
    september: { same: ['sep', 'sept'] },
    october: { same: ['oct'] },
    november: { same: ['nov'] },
    december: { same: ['dec'] },
};
