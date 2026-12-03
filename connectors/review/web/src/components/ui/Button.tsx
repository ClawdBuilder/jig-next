import type { ButtonHTMLAttributes, FC } from "react";

/**
 * `approve` is the one lime fill (Approve, and the passkey step that approves); `primary` is the ink fill of the other main
 * action; `secondary` is the outlined default; `quiet` is an underlined text button.
 */
type ButtonVariant = "approve" | "primary" | "quiet" | "secondary";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** The compact size, for buttons inside a thread. */
  small?: boolean;
  variant?: ButtonVariant;
};

const variantClassNames: Record<ButtonVariant, string> = {
  approve: "btn btn-approve",
  primary: "btn btn-primary",
  quiet: "btn btn-quiet",
  secondary: "btn",
};

/**
 * Renders a consistently styled button used across the review UI.
 */
export const Button: FC<ButtonProps> = ({
  className,
  small = false,
  type = "button",
  variant = "secondary",
  ...props
}) => (
  <button
    className={[variantClassNames[variant], small ? "btn-sm" : undefined, className]
      .filter((name) => name !== undefined)
      .join(" ")}
    type={type}
    {...props}
  />
);
