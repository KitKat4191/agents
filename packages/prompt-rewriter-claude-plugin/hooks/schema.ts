import type { Extracted } from "../types";

export type Schema =
	| { readonly type: "string" }
	| { readonly const: true }
	| { readonly type: "array"; readonly items: Schema; readonly minItems?: number; readonly maxItems?: number }
	| {
			readonly type: "object";
			readonly properties: { readonly [key: string]: Schema };
			readonly required: readonly string[];
			readonly additionalProperties: false;
	  };

export type Infer<S> = S extends { type: "string" }
	? string
	: S extends { const: infer C }
		? C
		: S extends { type: "array"; items: infer I }
			? Infer<I>[]
			: S extends { type: "object"; properties: infer P; required: readonly (infer R extends string)[] }
				? { [K in keyof P & R]: Infer<P[K]> } & { [K in Exclude<keyof P, R>]?: Infer<P[K]> }
				: never;

const text = { type: "string" } as const;

export const EXTRACTED = {
	type: "object",
	properties: {
		references: {
			type: "array",
			items: {
				type: "object",
				properties: {
					phrase: text,
					refersTo: text,
					relation: text,
					isOutsideConversation: { const: true },
					isAuthorsChoice: { const: true },
				},
				required: ["phrase", "refersTo"],
				additionalProperties: false,
			},
		},
		ambiguities: {
			type: "array",
			items: {
				type: "object",
				properties: { phrase: text, readings: { type: "array", items: text, minItems: 2, maxItems: 4 } },
				required: ["phrase", "readings"],
				additionalProperties: false,
			},
		},
		identifiers: { type: "array", items: text },
		corrections: {
			type: "array",
			items: {
				type: "object",
				properties: { meant: text, typed: text },
				required: ["meant", "typed"],
				additionalProperties: false,
			},
		},
	},
	required: ["references", "ambiguities", "identifiers", "corrections"],
	additionalProperties: false,
} as const satisfies Schema;

type Assignable<From extends To, To> = From;
export type ExtractedMatchesContract = [
	Assignable<Infer<typeof EXTRACTED>, Extracted>,
	Assignable<Extracted, Infer<typeof EXTRACTED>>,
];

export const REWRITTEN = {
	type: "object",
	properties: { rewrite: text },
	required: ["rewrite"],
	additionalProperties: false,
} as const satisfies Schema;

export function conformsTo<const S extends Schema>(schema: S, value: unknown): value is Infer<S> {
	if ("const" in schema) return value === schema.const;

	switch (schema.type) {
		case "string":
			return typeof value === "string";

		case "array":
			return (
				Array.isArray(value) &&
				value.length >= (schema.minItems ?? 0) &&
				value.length <= (schema.maxItems ?? Number.POSITIVE_INFINITY) &&
				value.every((item) => conformsTo(schema.items, item))
			);

		case "object": {
			if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
			const record = value as Record<string, unknown>;

			return (
				schema.required.every((key) => key in record) &&
				Object.entries(record).every(([key, field]) => {
					const property = schema.properties[key];

					return property !== undefined && conformsTo(property, field);
				})
			);
		}
	}
}

export function parse<const S extends Schema>(schema: S, reply: string): Infer<S> | undefined {
	let value: unknown;
	try {
		value = JSON.parse(reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1));
	} catch {
		return undefined;
	}

	return conformsTo(schema, value) ? value : undefined;
}
