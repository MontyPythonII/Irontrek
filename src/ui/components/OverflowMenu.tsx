import React, { useState } from 'react';
import { IconButton, Menu } from 'react-native-paper';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';

export interface MenuAction
{
    label : string;
    icon : string;
    onPress : () => void;
    destructive? : boolean;
    enabled? : boolean;
    testID? : string;
}

interface OverflowMenuProps
{
    actions : readonly MenuAction[];
    accessibilityLabel? : string;
    testID? : string;
}

/*
 * OverflowMenu
 * Three-dot button that opens a dropdown of actions; destructive actions are tinted with the error colour.
 */
export function OverflowMenu({ actions, accessibilityLabel = 'More actions', testID } : OverflowMenuProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const [open, setOpen] = useState<boolean>(false);
    return (
        <Menu
            visible={open}
            onDismiss={() => setOpen(false)}
            anchor={<IconButton icon={AppIcons.more} onPress={() => setOpen(true)} accessibilityLabel={accessibilityLabel} testID={testID} />}
            anchorPosition="bottom"
            contentStyle={{ backgroundColor: theme.colors.surfaceContainer }}
        >
            {actions.map((action) => (
                <Menu.Item
                    key={action.label}
                    title={action.label}
                    leadingIcon={action.icon}
                    titleStyle={action.destructive === true ? { color: theme.colors.error } : undefined}
                    testID={action.testID}
                    disabled={action.enabled === false}
                    onPress={() =>
                    {
                        setOpen(false);
                        action.onPress();
                    }}
                />
            ))}
        </Menu>
    );
}
