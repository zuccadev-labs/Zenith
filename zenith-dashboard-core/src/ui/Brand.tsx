export function Brand({ name }: { name: string }) {
  return (
    <span className="dash-brand" translate="no">
      <img src={new URL("favicon.svg", document.baseURI).pathname} alt="" width={24} height={24} />
      {name}
    </span>
  );
}
