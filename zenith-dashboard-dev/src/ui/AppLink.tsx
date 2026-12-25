import { Link, type LinkProps } from "react-router";

/** A link inside the app. Its own file so that screens do not depend on the router's names. */
export const AppLink = (props: LinkProps) => <Link {...props} />;
