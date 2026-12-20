export type Rating = "good" | "bad";

export type Rewrite = {
	id: string;
	at: string;
	prompt: string;
	references: string;
	rewrite: string;
	rating?: Rating;
};

export type Unrated = { id: string; rewrite: string };

declare module "claude-code" {
	interface PluginState {
		"prompt-rewriter": { unrated: Unrated | null };
	}
}
