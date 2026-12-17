import { expect, spyOn, test } from "bun:test";
import { configureEmbeddings, embedDocuments, embedQuery, QWEN, redactSecrets } from "../src/embed";

function vectorFor(index: number): number[] {
    const vector = Array(4096).fill(0);
    vector[index % 4096] = 2;
    return vector;
}

test("secret filtering removes PEM, tokens, passwords and env data from external requests and queries", async () => {
    const privatePem = "-----BEGIN OPENSSH PRIVATE KEY-----\nprivate-key-material-123\n-----END OPENSSH PRIVATE KEY-----";
    const githubToken = "ghp_abcdefghijklmnopqrstuvwx123456";
    const routerToken = "sk-or-v1-abcdefghijklmnopqrstuvwxyz1234567890";
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturesecret123456";
    const envBlock = "```env\nPUBLIC_NAME=visible\nSECRET_VALUE=envsegret\n```";
    const text = [
        "Public intro stays searchable.",
        privatePem,
        "API_KEY=supersecret123",
        "DB_PASSWORD=\"hello world password\"",
        "Authorization: Bearer token-material-abcdefgh",
        "postgres://user:databasepass@example.org/db",
        "github " + githubToken,
        "router " + routerToken,
        "jwt " + jwt,
        envBlock,
    ].join("\n");
    const redacted = redactSecrets(text);
    for (const secret of ["private-key-material-123", "supersecret123", "hello world password",
        "token-material-abcdefgh", "databasepass", githubToken, routerToken, jwt, "envsegret"]) {
        expect(redacted).not.toContain(secret);
    }
    expect(redacted).toContain("Public intro stays searchable.");
    expect(redacted).toContain("API_KEY=[REDACTED]");
    expect(redacted).toContain("[REDACTED_PRIVATE_KEY]");
    expect(redacted).toContain("[REDACTED_ENV]");
    expect(redactSecrets(redacted)).toBe(redacted);

    const bodies: any[] = [];
    const originalFetch = globalThis.fetch;
    const logs: string[] = [];
    const logSpies = ["log", "warn", "error"].map((name) =>
        spyOn(console, name as any).mockImplementation((...args: any[]) => { logs.push(args.map(String).join(" ")); }));
    globalThis.fetch = (async (_url: string, options: any) => {
        const body = JSON.parse(options.body);
        bodies.push(body);
        return Response.json({
            model: QWEN,
            data: body.input.map((_: string, index: number) => ({ index, embedding: vectorFor(index) })),
        });
    }) as typeof fetch;
    try {
        configureEmbeddings("test-key");
        await embedDocuments([{ title: "Sensitive note", text }]);
        await embedQuery("find api_key=querysecret and " + githubToken + " and password=querypass");
        expect(bodies.length).toBe(2);
        const sent = JSON.stringify(bodies);
        for (const secret of ["private-key-material-123", "supersecret123", "hello world password",
            "token-material-abcdefgh", "databasepass", githubToken, routerToken, jwt, "envsegret",
            "querysecret", "querypass"]) {
            expect(sent).not.toContain(secret);
        }
        expect(sent).toContain("Public intro stays searchable.");
        expect(bodies[0].input[0]).toContain("[REDACTED");
        expect(bodies[1].input[0]).toContain("[REDACTED");

        globalThis.fetch = (async () => new Response("private secret response", { status: 503 })) as typeof fetch;
        let errorText = "";
        try {
            await embedQuery("token " + routerToken);
        } catch (error: any) {
            errorText = String(error?.message || error);
        }
        expect(errorText).toContain("OpenRouter 503");
        expect(errorText).not.toContain(routerToken);
        expect(errorText).not.toContain("private secret response");
        expect(logs.join("\n")).not.toContain(routerToken);
        expect(logs.join("\n")).not.toContain("supersecret123");
    } finally {
        globalThis.fetch = originalFetch;
        configureEmbeddings(null);
        for (const spy of logSpies) spy.mockRestore();
    }
});

test("redacts private-key and password blocks at text boundaries", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nprivate-material-at-boundary\n-----END RSA PRIVATE KEY-----";
    for (const text of [pem, "intro\n" + pem, pem + "\nending", "-----BEGIN OPENSSH PRIVATE KEY-----\ntruncated-private-material"]) {
        expect(redactSecrets(text)).not.toContain("private-material-at-boundary");
        expect(redactSecrets(text)).not.toContain("truncated-private-material");
    }
    const source = "password: |\n  first-line-secret\n  second-line-secret\nnext: public";
    const safe = redactSecrets(source);
    expect(safe).not.toContain("first-line-secret");
    expect(safe).not.toContain("second-line-secret");
    expect(safe).toContain("next: public");
    expect(redactSecrets("~~~ .env\nDATABASE=postgres://u:p@host/db\n~~~")).not.toContain("postgres://u:p");
});
