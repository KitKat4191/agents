import { DynamicWorkerExecutor } from "@cloudflare/codemode";

function stubs(env, provider, names) {
	return Object.fromEntries(
		names.map((method) => [
			method,
			(...args) =>
				env.HOST.fetch("http://host/", {
					method: "POST",
					body: JSON.stringify({ provider, method, args }),
				})
					.then((response) => response.json())
					.then((reply) => {
						if (reply.error) throw new Error(reply.error);
						return reply.value;
					}),
		]),
	);
}

export default {
	async fetch(request, env) {
		const { code, names, timeoutMs } = await request.json();
		const executor = new DynamicWorkerExecutor({ loader: env.LOADER, timeout: timeoutMs });
		const providers = Object.entries(names).map(([provider, methods]) => ({
			name: provider,
			fns: stubs(env, provider, methods),
			positionalArgs: false,
		}));

		try {
			return Response.json(await executor.execute(code, providers));
		} catch (error) {
			return Response.json({ result: undefined, error: error?.stack ?? String(error) });
		}
	},
};
