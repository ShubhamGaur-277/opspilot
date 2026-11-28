/** Turn AWS SDK errors into messages a user can act on, without leaking internals. */
export function describeUpstreamError(err: unknown): string {
  const name = (err as { name?: string })?.name ?? "";
  const message = (err as { message?: string })?.message ?? "";
  if (name === "AccessDeniedException")
    return "AWS denied access to the Bedrock model. Enable model access in the Bedrock console and check IAM permissions.";
  if (name === "ThrottlingException" || name === "ServiceQuotaExceededException")
    return "Bedrock rate limit or daily quota reached. Wait and retry, or request a quota increase.";
  if (name === "ResourceNotFoundException" || name === "ValidationException")
    return `Bedrock rejected the request (${name}). Check the model ID and region in your .env, and that the model supports tool use.`;
  if (name === "CredentialsProviderError" || /Could not load credentials/i.test(message))
    return "No AWS credentials found. Run `aws configure` or `aws sso login`, or set AWS_PROFILE.";
  return "Something went wrong while running the agent. Check the server logs.";
}
