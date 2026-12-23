export type Rating = "good" | "bad";

export type Entity =
	| { phrases: string[]; refersTo: string; relation?: string; isOutsideConversation?: true }
	| { phrases: string[]; isAmbiguous: true }
	| { phrases: string[]; meant: string };

export type Rewrite = {
	id: string;
	at: string;
	prompt: string;
	entities: Entity[];
	rewrite: string;
	rating?: Rating;
	sent?: string;
};

declare module "claude-code" {
	interface PluginState {
		"prompt-suggestions": {
			suggestion:
				| { isComplete: false; isStale: boolean; typed: string; rewrite: string; run: number; earlier: string | null }
				| { isComplete: true; isStale: boolean; id: string; typed: string; rewrite: string }
				| null;
		};
	}
}
