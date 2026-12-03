/** Shown when the server cut a big diff or log; links to the full download. */
export function TruncatedNotice({ fullUrl, what = 'log' }: { fullUrl?: string | undefined; what?: string }) {
  return (
    <p className="warn-text truncated-notice">
      Output truncated —{' '}
      {fullUrl ? (
        <a href={fullUrl} download>
          download the full {what}
        </a>
      ) : (
        `the full ${what} is too large to show`
      )}
    </p>
  );
}
