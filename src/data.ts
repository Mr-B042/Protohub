import {
  Store,
  Landmark,
  Archive,
  ArrowLeftRight,
  BadgeDollarSign,
  Banknote,
  Bell,
  Bike,
  Bot,
  Box,
  Boxes,
  CalendarClock,
  Code2,
  CreditCard,
  Crown,
  FileText,
  HandCoins,
  Handshake,
  Headphones,
  ClipboardCheck,
  Phone,
  LayoutDashboard,
  RotateCcw,
  LayoutPanelTop,
  Megaphone,
  Share2,
  MessageCircle,
  Package,
  PackageCheck,
  ReceiptText,
  Repeat2,
  Settings,
  ShoppingBag,
  ShoppingCart,
  Target,
  TrendingUp,
  Trophy,
  Truck,
  Users,
  WalletCards,
  Bug,
  ClipboardList,
  ShieldAlert,
  Rocket,
  Send,
  Mail, MessagesSquare, PackagePlus, Mic } from "lucide-react";

export const navItems = [
  // Our Store (Bright, 9 Nov 2026): first, gold, for every role.
  { label: "Our Store", icon: Store },
  { label: "Dashboard", icon: LayoutDashboard, active: true },
  // Keep the primary workspaces together. The list is filtered by role, so
  // this single canonical order also keeps the Sales Rep mobile menu sane.
  { label: "Sales Rep Workspace", icon: Headphones },
  // ⚠️ The sidebar renders navItems FILTERED BY currentAllowedPages, so a page
  // missing here can never appear no matter what the role allowlist permits.
  // This row is what makes My Targets & Incentives reachable as its own page.
  { label: "My Targets & Incentives", icon: Target },
  { label: "Team Challenges", icon: Trophy },
  // My Bonuses (7 Dec 2026): every role that earns a bonus sees how it is going.
  { label: "My Bonuses", icon: HandCoins },
  { label: "Products & Stock", icon: Package },
  { label: "Manager Dashboard", icon: LayoutPanelTop },
  { label: "Orders", icon: ShoppingBag },
  { label: "Follow-up Queue", icon: CalendarClock },
  { label: "Closed Orders", icon: Archive },
  { label: "Scheduled Deliveries", icon: CalendarClock },
  { label: "Abandoned Carts", icon: ShoppingCart },
  // Social Leads Inbox (12 Nov 2026): Facebook / Instagram leads through ManyChat.
  { label: "Social Leads Inbox", icon: MessagesSquare },
  { label: "Customers", icon: ReceiptText },
  { label: "WhatsApp", icon: MessageCircle },
  // Telegram Automation Center (6 Nov 2026): Owner only.
  { label: "Telegram Bot", icon: Send },
  { label: "Notifications", icon: Bell },
  { label: "Deliveries", icon: PackageCheck },
  { label: "Inventory & Logistics Operations", icon: Boxes },
  { label: "Inventory", icon: Box },
  { label: "Sales Reps", icon: Users },
  { label: "Sales Teams", icon: Users },
  { label: "Upsell & Cross-sell Log", icon: TrendingUp },
  { label: "Weekend Stock Summary", icon: ClipboardCheck },
  { label: "Agents", icon: Truck },
  { label: "Personal Delivery Agents", icon: Bike },
  { label: "Waybill", icon: ArrowLeftRight },
  { label: "Payroll", icon: Banknote },
  // Staff Bonuses (7 Dec 2026): Owner - what every person earned, week by week.
  { label: "Staff Bonuses", icon: BadgeDollarSign },
  { label: "Expenses", icon: CreditCard },
  { label: "Finance & Accounting", icon: WalletCards },
  { label: "Stock Buying", icon: PackagePlus },
  // Loan Turnover (12 Dec 2026): Owner - money borrowed for stock, followed to the agents and back.
  { label: "Loan Turnover", icon: Landmark },
  // Call Recording (6 Dec 2026): Android call recording test, Owner + granted reps.
  { label: "Call Recording", icon: Mic },
  // Call Listening (7 Dec 2026): leaders play and score recorded customer calls.
  { label: "Call Listening", icon: Headphones },
  { label: "Product Trend", icon: TrendingUp },
  // Product Launch (1 Nov 2026): Owner-only Silent Test / Soft Launch controls.
  { label: "Product Launch", icon: Rocket },
  // Tracking Hub (2 Oct 2026): Pixels, CAPI, websites, links, ledger.
  { label: "Tracking Hub", icon: Share2 },
  { label: "Marketing Performance", icon: TrendingUp },
  { label: "Ad Tracking", icon: Megaphone },
  { label: "Marketing", icon: TrendingUp },
  { label: "Email Marketing", icon: Mail },
  { label: "User Management", icon: Users },
  { label: "Round-Robin", icon: Repeat2 },
  { label: "Embed Form", icon: Code2 },
  { label: "Call Rep Console", icon: Phone },
  { label: "Sales Closer Workspace", icon: Handshake },
  { label: "Sales Closers", icon: Trophy },
  { label: "Recovery Rep Dashboard", icon: RotateCcw },
  { label: "Head of Sales Rep", icon: Crown },
  { label: "Bonuses", icon: HandCoins },
  { label: "Weekly Reports", icon: FileText },
  { label: "Settings", icon: Settings },
  // Help & Support (Bright, 9 Oct 2026): Report a Bug and My Reports are open
  // to every role; Issue Management is the Owner's and Admins' bug centre.
  { label: "Report a Bug", icon: Bug },
  { label: "My Reports", icon: ClipboardList },
  { label: "Issue Management", icon: ShieldAlert }
];

export const summaryCards = [
  {
    label: "Total Revenue",
    value: "₦0",
    helper: "vs. previous period",
    trend: "+0.0%",
    icon: TrendingUp,
    tone: "blue"
  },
  {
    label: "Gross Profit",
    value: "₦0",
    helper: "Revenue - COGS",
    trend: "+0.0%",
    icon: BadgeDollarSign,
    tone: "emerald"
  },
  {
    label: "Net Profit",
    value: "₦0",
    helper: "After costs & expenses",
    trend: "+0.0%",
    icon: Banknote,
    tone: "violet"
  },
  {
    label: "Total Orders",
    value: "0",
    helper: "vs. previous period",
    trend: "+0.0%",
    icon: ShoppingBag,
    tone: "orange"
  },
  {
    label: "Fulfillment Rate",
    value: "0%",
    helper: "0% cancelled",
    icon: PackageCheck,
    tone: "teal"
  }
];

export const cartStats = [
  { label: "Total", value: "0", icon: ShoppingCart, tone: "blue" },
  { label: "Active", value: "0", icon: HandCoins, tone: "orange" },
  { label: "Contacted", value: "0", icon: MessageCircle, tone: "emerald" },
  { label: "Needs attention", value: "0", icon: Bell, tone: "rose" }
];

export const revenueData = Array.from({ length: 24 }, (_, index) => ({
  hour: String(index).padStart(2, "0") + ":",
  current: 0,
  previous: 0
}));

export const emptyProductsIcon = Package;
