// How much the demo takes, and what it says at each limit. Pure, so that the browser can use it too.

export const LIMITS = { characters: 1000, replyCharacters: 2000, perHour: 10, perDay: 100 };

export const LIMIT_MESSAGES = {
    empty: 'Please write your ticket first.',
    characters: 'A ticket can have at most 1,000 characters. Please shorten it.',
    hour: 'You have sent 10 tickets in the last hour, the most the demo takes from one address. Please try again later.',
    day: 'The demo has taken its 100 tickets of the last 24 hours. Please try again later.',
};

export const COMPARISON_MESSAGES = {
    origin: 'This can only be sent from this site.',
    owner: 'Only the owner can do this.',
    change: 'Say whether to save the comparison or to take it down.',
    none: 'There is no such comparison, or it is not one that can be saved.',
};

export const DECISION_MESSAGES = {
    origin: 'A decision can only be sent from this site.',
    ticket: 'There is no such ticket.',
    notYours: 'Only the visitor who sent this ticket, or the owner, can decide.',
    side: 'Say which side the decision is for.',
    decision: 'Say whether to approve or to decline.',
    decided: 'This ticket was already decided.',
    nothing: 'Nothing on this ticket waits for approval.',
    emptyReply: 'The reply is empty. Write one, or keep the draft.',
    longReply: 'A reply can have at most 2,000 characters. Please shorten it.',
};
