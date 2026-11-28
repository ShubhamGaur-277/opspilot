# API errors and webhooks troubleshooting

## HTTP 5xx errors

Server errors (500, 502, 503) are on our side. Check the status page first. If many requests fail, treat it as a potential incident: collect request IDs, the endpoint, and the first time of failure, and page the on-call engineer through the technical team. Enterprise customers with an SLA must get an update within 1 hour.

## HTTP 4xx errors

401 means the API key is missing or revoked. 403 means the key lacks permission for that resource. 429 means the customer hit a rate limit; the response includes a Retry-After header.

## Webhooks not firing

1. Check the webhook is enabled under Settings > Developers > Webhooks and subscribed to the right event (for example order.created).
2. Look at the delivery log: endpoints that fail 20 times in a row are automatically disabled.
3. Endpoints must respond with a 2xx status within 10 seconds and use HTTPS.
4. Re-enable the endpoint and use "Send test event" to confirm.

## Slow dashboard

Report pages over large date ranges can be slow. Suggest narrowing the date range; if a page takes over 30 seconds, escalate to the technical team with the page URL.
