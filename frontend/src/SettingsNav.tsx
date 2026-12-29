import type { Data } from "./model";
import { sections } from "./routes";
export function SettingsNav({
  data,
  page,
  go,
}: {
  data: Data;
  page: string;
  go: (s: string) => void;
}) {
  return (
    <>
      {sections
        .filter((s) => data.user.admin || !s.admin)
        .map(({ title, links }, i) => (
          <div key={title}>
            {i === 2 && (
              <strong className="server">{data.settings.name}</strong>
            )}
            <h3>{i ? title : data.user.name}</h3>
            {links.map(({ panel: key, label }) => {
              return (
                <button
                  className={key === page ? "active" : ""}
                  key={key}
                  onClick={() => go(key)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        ))}
    </>
  );
}
