// Whether the demo has what it needs from the environment. It imports nothing, so that a page can ask
// without loading the graph or the database.

export const NOT_SET_UP = "The demo isn't set up yet.";

export const isSetUp = (env: Record<string, string | undefined>) =>
    ['DATABASE_URL', 'OPENROUTER_API_KEY', 'VISITOR_SECRET'].every((name) => Boolean(env[name]?.trim()));
