/*
 * Supersets
 * How a routine's slots are linked into supersets and circuits. Each slot carries a group number: 0 means it stands alone, and neighbouring slots sharing a number are done as one block, alternating between them and resting once per round. Only neighbours can be linked, so everything here works on the list of group numbers in slot order.
 */

// Rewrites group numbers so each block of neighbours is numbered 1, 2, 3... in order and a slot with no linked neighbour is 0. Numbers that match without being next to each other (after a move, a removal or a merge) do not form a block.
export function normaliseGroups(groups : readonly number[]) : number[]
{
    let next = 0;
    return groups.map((group, index) =>
    {
        if (group === 0)
        {
            return 0;
        }
        if (index > 0 && groups[index - 1] === group)
        {
            return next;
        }
        if (index < groups.length - 1 && groups[index + 1] === group)
        {
            next += 1;
            return next;
        }
        return 0;
    });
}

// The indices of the block a slot belongs to, in order; just the slot itself when it stands alone.
export function blockOf(groups : readonly number[], index : number) : number[]
{
    const group = groups[index];
    if (group == null || group === 0)
    {
        return [index];
    }
    let first = index;
    while (first > 0 && groups[first - 1] === group)
    {
        first -= 1;
    }
    let last = index;
    while (last < groups.length - 1 && groups[last + 1] === group)
    {
        last += 1;
    }
    return Array.from({ length: last - first + 1 }, (_, offset) => first + offset);
}

// Every block of two or more slots, in order.
export function blocks(groups : readonly number[]) : number[][]
{
    return groups.map((_, index) => blockOf(groups, index)).filter((block, index) => block.length > 1 && block[0] === index);
}

export function isLinkedToNext(groups : readonly number[], index : number) : boolean
{
    return groups[index] !== 0 && index < groups.length - 1 && groups[index + 1] === groups[index];
}

function unusedGroup(groups : readonly number[]) : number
{
    return Math.max(0, ...groups) + 1;
}

// Joins a slot's block with the block of the slot below it.
export function linkWithNext(groups : readonly number[], index : number) : number[]
{
    if (index < 0 || index >= groups.length - 1 || isLinkedToNext(groups, index))
    {
        return normaliseGroups(groups);
    }
    const joined = new Set<number>([...blockOf(groups, index), ...blockOf(groups, index + 1)]);
    const group = unusedGroup(groups);
    return normaliseGroups(groups.map((current, position) => (joined.has(position) ? group : current)));
}

// Splits a block between a slot and the one below it; a half left with a single slot stops being a block.
export function unlinkFromNext(groups : readonly number[], index : number) : number[]
{
    if (!isLinkedToNext(groups, index))
    {
        return normaliseGroups(groups);
    }
    const lowerHalf = new Set<number>(blockOf(groups, index).filter((position) => position > index));
    const group = unusedGroup(groups);
    return normaliseGroups(groups.map((current, position) => (lowerHalf.has(position) ? group : current)));
}

// Group numbers after the slot at `from` moves to `to`. A slot dropped between two members of one block joins it, so moving an exercise into the middle of a superset does not split the superset; otherwise the slot stays in its block only while it still sits next to it.
export function moveGroup(groups : readonly number[], from : number, to : number) : number[]
{
    if (from < 0 || from >= groups.length || to < 0 || to >= groups.length || from === to)
    {
        return normaliseGroups(groups);
    }
    const moved = [...groups];
    const [group] = moved.splice(from, 1);
    moved.splice(to, 0, group);
    const before = to > 0 ? moved[to - 1] : 0;
    const after = to < moved.length - 1 ? moved[to + 1] : 0;
    if (before !== 0 && before === after)
    {
        moved[to] = before;
    }
    return normaliseGroups(moved);
}

// Two exercises done back to back are a superset; three or more are a circuit.
export function blockLabel(size : number) : string
{
    return size >= 3 ? 'Circuit' : 'Superset';
}
