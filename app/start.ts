const SHOWN_CHARACTERS = 120;

// A ticket's first words, for a list. Cut between characters, not through one.
export function start(text: string) {
    const characters = Array.from(text);
    return characters.length > SHOWN_CHARACTERS ? `${characters.slice(0, SHOWN_CHARACTERS).join('')}…` : text;
}
