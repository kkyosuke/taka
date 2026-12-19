export default function AccountHeading({ href, back, title, id }: {
  href: string;
  back: string;
  title: string;
  id?: string;
}) {
  return (
    <div className="row account-heading">
      <a href={href} title={back} aria-label={back}>
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M19 12H5m6-6-6 6 6 6" />
        </svg>
      </a>
      <h1 id={id}>{title}</h1>
    </div>
  );
}
