import {
  House, Home, ShoppingBag, ShoppingCart, ShoppingBasket, Utensils, UtensilsCrossed, Coffee, Pizza, Beer,
  Wine, Cake, Cookie, Car, CarFront, Bus, TrainFront, Plane, Bike, Fuel, SquareParking, Ship, Zap, Droplet,
  Droplets, Flame, Wifi, Phone, Smartphone, Tv, Lightbulb, Plug, Heart, HeartPulse, Stethoscope, Pill,
  Activity, Dumbbell, Baby, PawPrint, Dog, Cat, GraduationCap, Book, BookOpen, School, Pencil, Briefcase,
  BriefcaseBusiness, Building, Building2, Landmark, Wallet, WalletCards, CreditCard, Banknote, HandCoins,
  Coins, PiggyBank, Receipt, ReceiptText, DollarSign, Percent, ChartPie, PieChart, ChartColumn, ChartLine,
  ChartNoAxesColumn, TrendingUp, TrendingDown, Repeat, Repeat2, RefreshCw, Gift, PartyPopper, Gamepad2,
  Film, Clapperboard, Music, Headphones, Ticket, Camera, Palette, PenTool, Laptop, Monitor, HardDrive,
  Cloud, Shirt, Scissors, Sparkles, Gem, Watch, Flower2, Leaf, Sprout, TreePalm, Trees, Umbrella, Shield,
  ShieldCheck, Wrench, Hammer, Paintbrush, Sofa, Bed, Bath, WashingMachine, Key, Lock, MapPin, Globe,
  Compass, Luggage, Tent, Mountain, Sun, Moon, Star, Tag, Tags, Bookmark, User, Users, HandHeart,
  HeartHandshake, Church, Scale, FileText, Mail, Package, Truck, Calendar, CalendarDays, Clock, Bell,
  Target, Flag, Rocket, Store, Newspaper, MessageCircle, CircleHelp, Ellipsis, ArrowLeftRight, ArrowUpRight,
  Bitcoin, LayoutDashboard, SlidersHorizontal, Settings2, FlaskConical, Archive, Hospital, Syringe, Glasses,
  CircleCheck, CircleAlert, CircleDollarSign, TriangleAlert, Info, Download, Upload, Plus, type LucideIcon,
} from 'lucide-react'

/** Static imports keep the bundle to these icons. Keys are lucide names, as stored on categories. */
const REGISTRY: Record<string, LucideIcon> = {
  house: House, home: Home, 'shopping-bag': ShoppingBag, 'shopping-cart': ShoppingCart,
  'shopping-basket': ShoppingBasket, utensils: Utensils, 'utensils-crossed': UtensilsCrossed,
  coffee: Coffee, pizza: Pizza, beer: Beer, wine: Wine, cake: Cake, cookie: Cookie, car: Car,
  'car-front': CarFront, bus: Bus, 'train-front': TrainFront, plane: Plane, bike: Bike, fuel: Fuel,
  'square-parking': SquareParking, ship: Ship, zap: Zap, droplet: Droplet, droplets: Droplets, flame: Flame,
  wifi: Wifi, phone: Phone, smartphone: Smartphone, tv: Tv, lightbulb: Lightbulb, plug: Plug, heart: Heart,
  'heart-pulse': HeartPulse, stethoscope: Stethoscope, pill: Pill, activity: Activity, dumbbell: Dumbbell,
  baby: Baby, 'paw-print': PawPrint, dog: Dog, cat: Cat, 'graduation-cap': GraduationCap, book: Book,
  'book-open': BookOpen, school: School, pencil: Pencil, briefcase: Briefcase,
  'briefcase-business': BriefcaseBusiness, building: Building, 'building-2': Building2, landmark: Landmark,
  wallet: Wallet, 'wallet-cards': WalletCards, 'credit-card': CreditCard, banknote: Banknote,
  'hand-coins': HandCoins, coins: Coins, 'piggy-bank': PiggyBank, receipt: Receipt,
  'receipt-text': ReceiptText, 'dollar-sign': DollarSign, percent: Percent, 'chart-pie': ChartPie,
  'pie-chart': PieChart, 'chart-column': ChartColumn, 'chart-line': ChartLine,
  'chart-no-axes-column': ChartNoAxesColumn, 'trending-up': TrendingUp, 'trending-down': TrendingDown,
  repeat: Repeat, 'repeat-2': Repeat2, 'refresh-cw': RefreshCw, gift: Gift, 'party-popper': PartyPopper,
  'gamepad-2': Gamepad2, film: Film, clapperboard: Clapperboard, music: Music, headphones: Headphones,
  ticket: Ticket, camera: Camera, palette: Palette, 'pen-tool': PenTool, laptop: Laptop, monitor: Monitor,
  'hard-drive': HardDrive, cloud: Cloud, shirt: Shirt, scissors: Scissors, sparkles: Sparkles, gem: Gem,
  watch: Watch, 'flower-2': Flower2, leaf: Leaf, sprout: Sprout, 'tree-palm': TreePalm, trees: Trees,
  umbrella: Umbrella, shield: Shield, 'shield-check': ShieldCheck, wrench: Wrench, hammer: Hammer,
  paintbrush: Paintbrush, sofa: Sofa, bed: Bed, bath: Bath, 'washing-machine': WashingMachine, key: Key,
  lock: Lock, 'map-pin': MapPin, globe: Globe, compass: Compass, luggage: Luggage, tent: Tent,
  mountain: Mountain, sun: Sun, moon: Moon, star: Star, tag: Tag, tags: Tags, bookmark: Bookmark,
  user: User, users: Users, 'hand-heart': HandHeart, 'heart-handshake': HeartHandshake, church: Church,
  scale: Scale, 'file-text': FileText, mail: Mail, package: Package, truck: Truck, calendar: Calendar,
  'calendar-days': CalendarDays, clock: Clock, bell: Bell, target: Target, flag: Flag, rocket: Rocket,
  store: Store, newspaper: Newspaper, 'message-circle': MessageCircle, 'circle-help': CircleHelp,
  ellipsis: Ellipsis, 'arrow-left-right': ArrowLeftRight, 'arrow-up-right': ArrowUpRight, bitcoin: Bitcoin,
  'layout-dashboard': LayoutDashboard, 'sliders-horizontal': SlidersHorizontal, 'settings-2': Settings2,
  'flask-conical': FlaskConical, archive: Archive, hospital: Hospital, syringe: Syringe, glasses: Glasses,
  'circle-check': CircleCheck, 'circle-dollar-sign': CircleDollarSign, 'circle-alert': CircleAlert, 'triangle-alert': TriangleAlert, info: Info,
  download: Download, upload: Upload, plus: Plus,
}

/** Every registered key, for icon pickers. Aliases of the same drawing are left out. */
export const ICON_KEYS = Object.keys(REGISTRY).filter((k) => !['home', 'pie-chart', 'utensils-crossed'].includes(k))

export const getIcon = (name?: string): LucideIcon => (name && Object.hasOwn(REGISTRY, name) ? REGISTRY[name] : Tag)

export function Icon({ name, size = 18, className }: { name?: string; size?: number; className?: string }) {
  const Glyph = getIcon(name)
  return <Glyph size={size} strokeWidth={1.75} className={className} aria-hidden />
}
