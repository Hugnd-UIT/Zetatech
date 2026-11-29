"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { ChevronRight } from "lucide-react";
import { api } from "@/lib/api";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import type {
  NavBadge,
  NavGroup,
  NavMainItem,
  NavMainLinkItem,
  NavMainParentItem,
} from "@/navigation/sidebar/sidebar-items";
import { setVisibleInterval } from "@/lib/polling";

interface MainProps {
  readonly items: readonly NavGroup[];
}

interface ItemProps {
  readonly item: NavMainItem;
  readonly isActive: (item: NavMainItem) => boolean;
  readonly isSubActive: (url: string) => boolean;
  readonly isOpen: (item: NavMainParentItem) => boolean;
}

interface LinkProps {
  readonly item: NavMainLinkItem;
  readonly isActive: boolean;
  readonly fallback: boolean;
}

interface IconProps {
  readonly item: NavMainLinkItem;
  readonly fallback: boolean;
}

interface DropdownProps {
  readonly item: NavMainParentItem;
  readonly isActive: boolean;
  readonly isSubActive: (url: string) => boolean;
}

interface CollapseProps {
  readonly item: NavMainParentItem;
  readonly isActive: boolean;
  readonly defaultOpen: boolean;
  readonly isSubActive: (url: string) => boolean;
}

function Fallback({ title }: { title: string }) {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center rounded-xs font-medium text-[10px] outline">
      {title.slice(0, 1)}
    </span>
  );
}

function hasSubs(item: NavMainItem): item is NavMainParentItem {
  return Boolean(item.subItems?.length);
}

export function NavMain({ items }: MainProps) {
  const raw = usePathname();
  const path = (() => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  })();

  const isActive = (item: NavMainItem) => {
    if (hasSubs(item)) {
      return item.subItems.some((sub) => path.startsWith(sub.url));
    }
    return path === item.url;
  };

  const isSubActive = (url: string) => {
    return path === url;
  };

  const isOpen = (item: NavMainParentItem) => {
    return item.subItems.some((sub) => path.startsWith(sub.url));
  };

  return (
    <>
      {items.map((group) => (
        <SidebarGroup key={group.id}>
          {group.label && (
            <SidebarGroupLabel className="group-data-[collapsible=icon]:pointer-events-none">
              {group.label}
            </SidebarGroupLabel>
          )}
          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => (
                <Item
                  key={item.id}
                  item={item}
                  isActive={isActive}
                  isSubActive={isSubActive}
                  isOpen={isOpen}
                />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </>
  );
}

function Item({ item, isActive, isSubActive, isOpen }: ItemProps) {
  const { state, isMobile } = useSidebar();
  const collapsed = state === "collapsed" && !isMobile;

  if (!hasSubs(item)) {
    return <NavLink item={item} isActive={isActive(item)} fallback={collapsed} />;
  }

  if (collapsed) {
    return <Dropdown item={item} isActive={isActive(item)} isSubActive={isSubActive} />;
  }

  return (
    <Collapse
      item={item}
      isActive={isActive(item)}
      defaultOpen={isOpen(item)}
      isSubActive={isSubActive}
    />
  );
}

function PendingBadge() {
  const [count, setCount] = React.useState(0);

  React.useEffect(() => {
    let live = true;

    async function poll() {
      try {
        const list = await api.interceptPending();
        if (live) setCount(list.length);
      } catch {
      }
    }

    poll();
    const stop = setVisibleInterval(poll, 5000);
    return () => {
      live = false;
      stop();
    };
  }, []);

  if (count === 0) return null;

  return (
    <SidebarMenuBadge className="flex h-4.5 min-w-[18px] items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold leading-none text-white shadow-sm ring-1 ring-amber-400/40">
      {count > 99 ? "99+" : count}
    </SidebarMenuBadge>
  );
}

function NavLink({ item, isActive, fallback }: LinkProps) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild aria-disabled={item.disabled} tooltip={item.title} isActive={isActive}>
        <Link
          prefetch={false}
          href={item.url}
          target={item.newTab ? "_blank" : undefined}
          rel={item.newTab ? "noreferrer" : undefined}
        >
          <NavIcon item={item} fallback={fallback} />
          <span>{item.title}</span>
        </Link>
      </SidebarMenuButton>
      {item.id === "approvals" ? <PendingBadge /> : <ItemBadge badge={item.badge} />}
    </SidebarMenuItem>
  );
}

function NavIcon({ item, fallback }: IconProps) {
  const Icon = item.icon;

  if (Icon) {
    return <Icon />;
  }

  if (fallback) {
    return <Fallback title={item.title} />;
  }

  return null;
}

function Dropdown({ item, isActive, isSubActive }: DropdownProps) {
  const Icon = item.icon;

  return (
    <SidebarMenuItem>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarMenuButton tooltip={item.title} isActive={isActive} disabled={item.disabled}>
            {Icon ? <Icon /> : <Fallback title={item.title} />}
            <span>{item.title}</span>
          </SidebarMenuButton>
        </DropdownMenuTrigger>

        <DropdownMenuContent side="right" align="start" sideOffset={12} className="w-48">
          <DropdownMenuGroup>
            {item.subItems.map((sub) => {
              const SubIcon = sub.icon;

              return (
                <DropdownMenuItem key={sub.id} asChild disabled={sub.disabled}>
                  <Link
                    prefetch={false}
                    href={sub.url}
                    target={sub.newTab ? "_blank" : undefined}
                    rel={sub.newTab ? "noreferrer" : undefined}
                    aria-current={isSubActive(sub.url) ? "page" : undefined}
                    className="flex items-center gap-2"
                  >
                    {SubIcon && <SubIcon />}
                    <span>{sub.title}</span>
                  </Link>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
}

function Collapse({ item, isActive, defaultOpen, isSubActive }: CollapseProps) {
  const Icon = item.icon;

  return (
    <Collapsible asChild defaultOpen={defaultOpen} className="group/collapsible">
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton tooltip={item.title} isActive={isActive} disabled={item.disabled}>
            {Icon && <Icon />}
            <span>{item.title}</span>
            <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <ItemBadge badge={item.badge} />

        <CollapsibleContent>
          <SidebarMenuSub>
            {item.subItems.map((sub) => {
              const SubIcon = sub.icon;

              return (
                <SidebarMenuSubItem key={sub.id}>
                  <SidebarMenuSubButton
                    asChild
                    aria-disabled={sub.disabled}
                    isActive={isSubActive(sub.url)}
                  >
                    <Link
                      prefetch={false}
                      href={sub.url}
                      target={sub.newTab ? "_blank" : undefined}
                      rel={sub.newTab ? "noreferrer" : undefined}
                    >
                      {SubIcon && <SubIcon />}
                      <span>{sub.title}</span>
                    </Link>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              );
            })}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}

function ItemBadge({ badge }: { badge?: NavBadge }) {
  if (!badge) {
    return null;
  }

  return (
    <SidebarMenuBadge
      className={cn(
        "rounded-sm border capitalize",
        badge === "new" &&
          "border-green-600 text-green-600 peer-hover/menu-button:text-green-600 peer-data-active/menu-button:text-green-600",
        badge === "soon" && "border-muted-foreground text-muted-foreground",
      )}
    >
      {t(badge)}
    </SidebarMenuBadge>
  );
}
