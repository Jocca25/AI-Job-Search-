import { useState } from "react";

type Props = {
  id: string;
  value: string[];
  onChange: (items: string[]) => void;
};

/** Comma-separated list. Keeps the raw text while typing, so commas and spaces are not eaten. */
export function ListInput({ id, value, onChange }: Props) {
  const [text, setText] = useState(value.join(", "));
  return (
    <input
      id={id}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(
          e.target.value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        );
      }}
    />
  );
}
