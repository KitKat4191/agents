export type Rating = "good" | "bad";

export type Reference = {
	phrase: string;
	refersTo: string;
	relation?: string;
	isOutsideConversation?: true;
	isAuthorsChoice?: true;
};

export type Ambiguity = { phrase: string; readings: string[] };

export type Correction = { meant: string; typed: string };

export type Extracted = {
	references: Reference[];
	ambiguities: Ambiguity[];
	identifiers: string[];
	corrections: Correction[];
};

export type Rewrite = {
	id: string;
	at: string;
	prompt: string;
	references: Extracted;
	rewrite: string;
	rating?: Rating;
	sent?: string;
};

export type Unrated = { id: string; rewrite: string };

declare module "claude-code" {
	interface PluginState {
		"prompt-rewriter": { unrated: Unrated | null; awaitingReview: boolean; underReview: { typed: string; rewrite: string } | null;
			annotations: Record<string, string>;
			sentAs: Record<string, string>;
			suggestion: { id: string; typed: string; rewrite: string } | null;
		};
	}
}
