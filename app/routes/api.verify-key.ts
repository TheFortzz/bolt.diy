import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';

/**
 * Server-side API-key check used by the Studio start screen.
 *
 * A saved key is only accepted once the provider itself confirms it: every
 * provider here is asked for a cheap authenticated read (its model list, or
 * OpenRouter's key info). Anything that answers 401/403 is reported back as a
 * bad key so the user never gets a "saved" key that fails on the first prompt.
 */

type VerifyBody = {
  provider?: string;
  key?: string;
  baseUrl?: string;
};

const OPENAI_COMPATIBLE_BASE: Record<string, string> = {
  OpenAI: 'https://api.openai.com/v1',
  Groq: 'https://api.groq.com/openai/v1',
  Together: 'https://api.together.xyz/v1',
  Deepseek: 'https://api.deepseek.com',
  Mistral: 'https://api.mistral.ai/v1',
  xAI: 'https://api.x.ai/v1',
  HuggingFace: 'https://api-inference.huggingface.co/v1',
  Cohere: 'https://api.cohere.com/v1',
  GLM: 'https://open.bigmodel.cn/api/paas/v4',
};

const TIMEOUT_MS = 12_000;

function clean(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function normaliseBaseUrl(value: string) {
  return value.replace(/\/+$/, '');
}

async function fetchWithTimeout(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function friendlyMessage(status: number, provider: string, detail: string) {
  if (status === 401 || status === 403) {
    return `${provider} rejected this key. Check for a missing or extra character and try again.`;
  }

  if (status === 404) {
    return `${provider} did not expose its model list. Double-check the endpoint URL (Settings → Providers).`;
  }

  if (status === 429) {
    return `${provider} accepted the key but is rate limiting right now. The key looks valid — try saving again in a moment.`;
  }

  return detail || `${provider} could not confirm the key (HTTP ${status}).`;
}

export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== 'POST') {
    return json({ ok: false, error: 'POST required.' }, { status: 405 });
  }

  let body: VerifyBody;

  try {
    body = (await request.json()) as VerifyBody;
  } catch {
    return json({ ok: false, error: 'Send a JSON body with provider and key.' }, { status: 400 });
  }

  const provider = clean(body.provider);
  const key = clean(body.key);
  const baseUrl = normaliseBaseUrl(clean(body.baseUrl));

  if (!provider) {
    return json({ ok: false, error: 'Choose an AI provider first.' }, { status: 400 });
  }

  if (!key) {
    return json({ ok: false, error: 'Paste your API key first.' }, { status: 400 });
  }

  let url: string;
  let init: RequestInit;

  if (provider === 'Anthropic') {
    url = 'https://api.anthropic.com/v1/models?limit=1';
    init = {
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
    };
  } else if (provider === 'Google') {
    url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=1`;
    init = {};
  } else if (provider === 'OpenRouter') {
    // /models is public, so ask for the key's own metadata instead.
    url = 'https://openrouter.ai/api/v1/key';
    init = { headers: { Authorization: `Bearer ${key}` } };
  } else if (provider === 'OpenAILike') {
    if (!baseUrl) {
      return json(
        {
          ok: false,
          error: 'Add your endpoint base URL in Settings → Providers, then verify the key.',
        },
        { status: 400 },
      );
    }
    url = `${baseUrl}/models`;
    init = { headers: { Authorization: `Bearer ${key}` } };
  } else {
    const base = baseUrl || OPENAI_COMPATIBLE_BASE[provider];

    if (!base) {
      return json(
        {
          ok: false,
          error: `Open ${provider}'s settings and add a base URL before verifying this key.`,
        },
        { status: 400 },
      );
    }

    url = `${base}/models`;
    init = { headers: { Authorization: `Bearer ${key}` } };
  }

  try {
    const response = await fetchWithTimeout(url, { method: 'GET', ...init });

    if (response.ok) {
      return json({ ok: true, provider });
    }

    let detail = '';

    try {
      const text = await response.text();
      detail = text.slice(0, 300);
    } catch {
      detail = '';
    }

    return json({
      ok: false,
      status: response.status,
      error: friendlyMessage(response.status, provider, detail),
    });
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';

    return json({
      ok: false,
      error: aborted
        ? `${provider} took too long to answer. Check your connection and try again.`
        : `Could not reach ${provider}. Check the provider's base URL and try again.`,
    });
  }
}
