import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import React from 'react';

// Names with this prefix come from Google's Material Icons font (the glyphs Compose uses); anything else is a Material Community icon, which Paper's own components ask for internally.
const MATERIAL_PREFIX = 'mi:';

/*
 * AppIcons
 * Every icon the screens use, by meaning. Keeping them in one table lets a unit test prove each glyph exists in its font.
 */
export const AppIcons = {
    add: 'mi:add',
    arrowDown: 'mi:arrow-downward',
    arrowUp: 'mi:arrow-upward',
    back: 'mi:arrow-back',
    bolt: 'mi:bolt',
    calendar: 'mi:calendar-month',
    calendarOutline: 'calendar-month-outline',
    check: 'mi:check',
    checkCircle: 'mi:check-circle',
    chevronLeft: 'mi:chevron-left',
    chevronRight: 'mi:chevron-right',
    close: 'mi:close',
    copy: 'mi:content-copy',
    delete: 'mi:delete-outline',
    download: 'mi:download',
    edit: 'mi:edit',
    event: 'mi:event',
    eventAvailable: 'mi:event-available',
    eventBusy: 'mi:event-busy',
    fileOpen: 'mi:file-open',
    fitness: 'mi:fitness-center',
    history: 'mi:history',
    home: 'mi:home',
    homeOutline: 'home-outline',
    insights: 'mi:insights',
    link: 'mi:link',
    linkOff: 'mi:link-off',
    more: 'mi:more-vert',
    note: 'note-text',
    noteOutline: 'note-outline',
    paste: 'mi:content-paste',
    pause: 'mi:pause',
    pieChart: 'mi:pie-chart',
    play: 'mi:play-arrow',
    qrScanner: 'mi:qr-code-scanner',
    repeat: 'mi:repeat',
    schedule: 'mi:schedule',
    search: 'mi:search',
    settings: 'mi:settings',
    settingsOutline: 'cog-outline',
    share: 'mi:share',
    showChart: 'mi:show-chart',
    skipNext: 'mi:skip-next',
    swap: 'mi:swap-horiz',
    timer: 'mi:timer',
    trendingUp: 'mi:trending-up'
} as const;

export type AppIconName = (typeof AppIcons)[keyof typeof AppIcons];

export function isMaterialIcon(name : string) : boolean
{
    return name.startsWith(MATERIAL_PREFIX);
}

export function materialName(name : string) : string
{
    return name.slice(MATERIAL_PREFIX.length);
}

interface IconRendererProps
{
    name : string;
    color? : string;
    size : number;
    testID? : string;
}

// Paper's icon hook: routes every icon, including those inside Paper components, to the right font.
export function renderIcon({ name, color, size, testID } : IconRendererProps) : React.JSX.Element
{
    if (isMaterialIcon(name))
    {
        return <MaterialIcons name={materialName(name) as React.ComponentProps<typeof MaterialIcons>['name']} color={color} size={size} testID={testID} />;
    }
    return <MaterialCommunityIcons name={name as React.ComponentProps<typeof MaterialCommunityIcons>['name']} color={color} size={size} testID={testID} />;
}
