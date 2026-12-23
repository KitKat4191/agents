import type { Entity } from "../types";

export type Schema =
	| { readonly type: "string" }
	| { readonly const: true }
	| { readonly anyOf: readonly Schema[] }
	| { readonly type: "array"; readonly items: Schema }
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
		: S extends { anyOf: readonly (infer A)[] }
			? A extends unknown ? Infer<A> : never
		: S extends { type: "array"; items: infer I }
			? Infer<I>[]
			: S extends { type: "object"; properties: infer P; required: readonly (infer R extends string)[] }
				? { [K in keyof P & R]: Infer<P[K]> } & { [K in Exclude<keyof P, R>]?: Infer<P[K]> }
				: never;

const text = { type: "string" } as const;

const phrases = { type: "array", items: text } as const;

export const EXTRACTED = {
	type: "array",
	items: {
		anyOf: [
			{
				type: "object",
				properties: { phrases, refersTo: text, relation: text, isOutsideConversation: { const: true } },
				required: ["phrases", "refersTo"],
				additionalProperties: false,
			},
			{
				type: "object",
				properties: { phrases, isAmbiguous: { const: true } },
				required: ["phrases", "isAmbiguous"],
				additionalProperties: false,
			},
			{
				type: "object",
				properties: { phrases, meant: text },
				required: ["phrases", "meant"],
				additionalProperties: false,
			},
		],
	},
} as const satisfies Schema;

type Assignable<From extends To, To> = From;
export type ExtractedMatchesContract = [
	Assignable<Infer<typeof EXTRACTED>, Entity[]>,
	Assignable<Entity[], Infer<typeof EXTRACTED>>,
];

function matches(schema: Schema, value: unknown): boolean {
	if ("const" in schema) return value === schema.const;
	if ("anyOf" in schema) return schema.anyOf.some((variant) => matches(variant, value));

	switch (schema.type) {
		case "string":
			return typeof value === "string";

		case "array":
			return (
				Array.isArray(value) &&
				value.every((item) => matches(schema.items, item))
			);

		case "object": {
			if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
			const record = value as Record<string, unknown>;

			return (
				schema.required.every((key) => key in record) &&
				Object.entries(record).every(([key, field]) => {
					const property = schema.properties[key];

					return property !== undefined && matches(property, field);
				})
			);
		}
	}
}

export function parseEntities(reply: string): Entity[] | undefined {
	let value: unknown;
	try {
		value = JSON.parse(reply.slice(reply.indexOf("["), reply.lastIndexOf("]") + 1));
	} catch {
		return undefined;
	}

	return matches(EXTRACTED, value) ? (value as Entity[]) : undefined;
}
