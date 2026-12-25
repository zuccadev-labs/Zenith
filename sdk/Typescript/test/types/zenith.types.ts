// Written by `zen types` from the classes of the server. Do not edit it: run the command again.
// deno-fmt-ignore-file
// deno-lint-ignore-file
/* eslint-disable */
import type * as $ from "@zuccadev-labs/zenith-client";

/** The fields of each class. Those without `?` are required to save an object. */
export interface ZenithClasses {
  Author: $.ZenithServerFields & {
    name: string;
    ACL?: $.ZenithACL;
  };
  Date: $.ZenithServerFields & {
    day?: number;
    ACL?: $.ZenithACL;
  };
  Post: $.ZenithServerFields & {
    "a \"quoted\" name"?: string;
    any?: $.ZenithPointer;
    area?: $.ZenithPolygon;
    author?: $.ZenithPointer<"Author"> | $.ZenithIncluded<"Author", ZenithClasses["Author"]>;
    cover?: $.ZenithFileValue;
    draft?: boolean;
    meta?: { [key: string]: any };
    odd?: any;
    place?: $.ZenithGeoPoint;
    publishedAt?: $.ZenithDate;
    raw?: $.ZenithBytes;
    readers?: $.ZenithRelation<"_User">;
    series?: $.ZenithPointer<"NotHere">;
    tags?: any[];
    title: string;
    views?: number;
    ACL?: $.ZenithACL;
  };
  _Role: $.ZenithServerFields & {
    name: string;
    ACL?: $.ZenithACL;
  };
  _User: $.ZenithServerFields & {
    username?: string;
    ACL?: $.ZenithACL;
  };
  string: $.ZenithServerFields & {
    ACL?: $.ZenithACL;
  };
}

export type Author = $.ZenithObject<ZenithClasses["Author"]>;
export type Date = $.ZenithObject<ZenithClasses["Date"]>;
export type Post = $.ZenithObject<ZenithClasses["Post"]>;
export type _Role = $.ZenithObject<ZenithClasses["_Role"]>;
export type _User = $.ZenithObject<ZenithClasses["_User"]>;
