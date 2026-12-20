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

declare module "claude-code" {
	interface PluginState {
		"better-prompt": {
			suggestion:
				| { isComplete: false; isStale: boolean; typed: string; rewrite: string; question: Ambiguity | null; run: number; earlier: string | null }
				| { isComplete: true; isStale: boolean; id: string; typed: string; rewrite: string; question: Ambiguity | null }
				| null;
		};
	}
}
