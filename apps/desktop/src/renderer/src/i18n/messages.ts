export const MESSAGES = {
  // Common
  'common.cancel': { zh: '取消', en: 'Cancel' },
  'common.save': { zh: '保存', en: 'Save' },
  'common.create': { zh: '创建', en: 'Create' },
  'common.creating': { zh: '创建中...', en: 'Creating...' },
  'common.edit': { zh: '编辑', en: 'Edit' },
  'common.close': { zh: '关闭', en: 'Close' },
  'common.clear': { zh: '清除', en: 'Clear' },
  'common.retry': { zh: '重试', en: 'Retry' },
  'common.today': { zh: '今天', en: 'Today' },
  'common.sync': { zh: '同步', en: 'Sync' },
  'common.syncing': { zh: '同步中', en: 'Syncing' },
  'common.pendingSync': { zh: '待同步', en: 'Pending sync' },
  'common.syncUnconfirmed': { zh: '结果未确认', en: 'Unconfirmed' },
  'common.noPriority': { zh: '无优先级', en: 'No priority' },
  'common.unassigned': { zh: '未分配', en: 'Unassigned' },
  'common.noLabel': { zh: '无标签', en: 'No label' },
  'common.openInGithub': { zh: '在 GitHub 中打开', en: 'Open in GitHub' },

  // App shell
  'app.toggleSidebarTooltip': { zh: '收起/展开侧边栏 (⌘\\)', en: 'Toggle sidebar (⌘\\)' },
  'app.updatedAgo': { zh: '{time}更新', en: 'Updated {time}' },
  'app.updatedAt': { zh: '上次更新 {time}', en: 'Last updated {time}' },
  'app.notUpdatedYet': { zh: '尚未更新', en: 'Not updated yet' },
  'app.updating': { zh: '更新中', en: 'Updating' },
  'app.refreshSlowed': {
    zh: 'GitHub 额度剩余不多，自动刷新已放慢',
    en: 'The GitHub quota is running low, so automatic refresh has slowed down'
  },
  'app.refreshPaused': {
    zh: 'GitHub 额度快用完了，自动刷新已暂停，仍可手动刷新',
    en: 'The GitHub quota is almost used up. Automatic refresh is paused; you can still sync by hand'
  },
  'app.syncTooltip': { zh: '刷新当前视图 (⌘R)', en: 'Refresh current view (⌘R)' },
  'app.loadingProjects': { zh: '正在加载本地工作区…', en: 'Loading local workspaces…' },
  'app.emptyProjectsHint': {
    zh: '在左侧选择已有工作区，或点击「新建」添加一个本地目录',
    en: 'Select a workspace on the left, or click "New" to add a local folder'
  },

  // Time formatting
  'time.justNow': { zh: '刚刚', en: 'just now' },
  'time.minutesAgo': { zh: '{n} 分钟前', en: '{n}m ago' },
  'time.hoursAgo': { zh: '{n} 小时前', en: '{n}h ago' },
  'time.daysAgo': { zh: '{n} 天前', en: '{n}d ago' },
  'time.lt1m': { zh: '<1分钟', en: '<1m' },

  // Sidebar
  'sidebar.inbox': { zh: '全局收件箱', en: 'Global Inbox' },
  'sidebar.pullRequests': { zh: '全局 PR', en: 'Global PRs' },
  'workspace.local': { zh: '本地', en: 'Local' },
  'workspace.add': { zh: '添加本地项目', en: 'Add local project' },
  'workspace.remove': { zh: '从本地列表移除，保留文件', en: 'Remove from Local and keep files' },
  'workspace.error': { zh: '无法读取项目，请检查目录和访问权限。', en: 'Cannot read project. Check the folder and permissions.' },
  'workspace.empty': { zh: '暂无待处理的问题或提醒', en: 'No pending questions or requests' },
  'workspace.question': { zh: '待答复', en: 'Question' },
  'workspace.attention': { zh: '需关注', en: 'Attention' },
  'workspace.bind': { zh: '绑定本地仓库', en: 'Connect local repository' },
  'workspace.noRepo': { zh: '请先在项目属性中选择默认仓库。', en: 'Choose a default repository in project properties first.' },
  'workspace.noHistory': { zh: '暂无项目动态', en: 'No project activity yet' },
  'workspace.start': { zh: '前往任务页初始化 Workstream', en: 'Go to Tasks to initialize Workstream' },
  'workspace.progress': { zh: '已完成 {done} / {total} 项', en: '{done} of {total} tasks done' },
  'workspace.agents': { zh: '运行 {running} · 等待 {waiting} · 待复核 {review}', en: '{running} running · {waiting} waiting · {review} to review' },
  'workspace.loading': { zh: '正在读取项目…', en: 'Loading project…' },
  'header.tasks': { zh: '任务', en: 'Tasks' },
  'header.agents': { zh: '智能体', en: 'Agents' },
  'header.inbox': { zh: '收件箱', en: 'Inbox' },
  'header.files': { zh: '文件', en: 'Files' },
  'header.more': { zh: '更多视图', en: 'More views' },
  'sidebar.projects': { zh: '工作区', en: 'Workspaces' },
  'sidebar.newProject': { zh: '新建', en: 'New' },
  'sidebar.newProjectTooltip': {
    zh: '新建工作区或工作流',
    en: 'Create a workspace or workstream'
  },
  'sidebar.noEnabledAccountHint': {
    zh: '未检测到启用账号，请在左下角设置中检查 gh 登录或添加 PAT。',
    en: 'No active account found. Check gh CLI login or add a PAT in Settings.'
  },
  'sidebar.noActiveProjects': { zh: '暂无本地工作区', en: 'No local workspaces' },
  'sidebar.settings': { zh: '设置', en: 'Settings' },
  'sidebar.searchTooltip': { zh: '全局搜索与命令 (⌘K)', en: 'Search & commands (⌘K)' },
  'sidebar.newIssueTooltip': { zh: '新建任务 (C)', en: 'New Issue (C)' },
  'sidebar.pendingSyncTooltip': { zh: '待推送到 GitHub', en: 'Pending push to GitHub' },
  'sidebar.rateLimitedTooltip': {
    zh: 'GitHub 限流中，预计 {time} 恢复同步',
    en: 'GitHub rate limit reached, sync resumes around {time}'
  },
  'sidebar.syncAccountLabel': { zh: '同步 {login} 的项目', en: 'Sync projects of {login}' },
  'sidebar.syncAccount': { zh: '同步此账号的项目', en: 'Sync this account’s projects' },
  'sidebar.syncAccountListOnly': {
    zh: 'GitHub 额度剩余不多，只同步项目列表',
    en: 'The GitHub quota is running low, so this only syncs the project list'
  },
  'sidebar.syncingAccount': { zh: '正在同步此账号...', en: 'Syncing this account...' },
  'sidebar.boardNotLoaded': { zh: '打开后加载任务', en: 'Issues load when you open it' },
  'rateLimit.pill': { zh: 'GitHub 限流 · {time} 恢复', en: 'Rate limited · resumes {time}' },
  'rateLimit.pillCompact': { zh: '{time} 恢复', en: 'Paused until {time}' },
  'rateLimit.title': { zh: 'GitHub 限流中', en: 'GitHub rate limit reached' },
  'rateLimit.body': {
    zh: '同步已暂停，到点后自动继续。这期间对任务的修改会先存在本地。',
    en: 'Sync is paused and resumes on its own. Issue edits stay on this Mac until then.'
  },
  'rateLimit.resumesAt': { zh: '预计恢复', en: 'Resumes around' },
  'rateLimit.pending': { zh: '等待推送的修改', en: 'Edits waiting to push' },
  'sidebar.pinOnTop': { zh: '置顶悬浮在宿主窗口旁', en: 'Pin window above others' },
  'sidebar.unpinOnTop': { zh: '取消置顶悬浮', en: 'Unpin window' },
  'sidebar.toggleCompact': {
    zh: '切换窄栏伴随宽度 (430px / 1240px)',
    en: 'Toggle companion strip width (430px / 1240px)'
  },

  // Project Header & Display
  'header.overview': { zh: '概览', en: 'Overview' },
  'header.activity': { zh: '动态', en: 'Activity' },
  'header.issues': { zh: '任务', en: 'Issues' },
  'header.prs': { zh: 'PRs', en: 'PRs' },
  'header.reviewQueue': { zh: '待审 PR 队列', en: 'Review queue' },
  'header.openProjectInGithub': { zh: '在 GitHub 中打开项目', en: 'Open Project in GitHub' },
  'header.favorite': { zh: '加入收藏', en: 'Add to Favorites' },
  'header.unfavorite': { zh: '取消收藏', en: 'Remove from Favorites' },
  'header.newIssueBtn': { zh: '新建任务', en: 'New issue' },
  'header.newIssueTooltip': { zh: '新建任务 (C)', en: 'New issue (C)' },
  'header.filterIssues': { zh: '过滤任务', en: 'Filter issues' },
  'header.filterPlaceholder': {
    zh: '过滤任务标题、#编号或仓库名...',
    en: 'Filter by title, #number, or repo...'
  },
  'header.display': { zh: '视图', en: 'Display' },
  'header.displayTooltip': {
    zh: '视图设置 (V 切换列表 / 看板)',
    en: 'Display options (V toggles List / Board)'
  },
  'header.displayCompactTooltip': { zh: '视图与显示设置', en: 'Display & view options' },
  'header.list': { zh: '列表', en: 'List' },
  'header.board': { zh: '看板', en: 'Board' },
  'header.grouping': { zh: '分组方式', en: 'Grouping' },
  'header.ordering': { zh: '排序方式', en: 'Ordering' },
  'header.groupStatus': { zh: '状态', en: 'Status' },
  'header.groupPriority': { zh: '优先级', en: 'Priority' },
  'header.groupAssignee': { zh: '负责人', en: 'Assignee' },
  'header.groupAgent': { zh: 'Agent', en: 'Agent' },
  'header.groupRepo': { zh: '仓库', en: 'Repository' },
  'header.groupNone': { zh: '不分组', en: 'No grouping' },
  'header.orderPriority': { zh: '优先级', en: 'Priority' },
  'header.orderUpdated': { zh: '最近更新', en: 'Updated' },
  'header.orderNumber': { zh: '编号', en: 'Number' },
  'header.orderCompletedByRecency': {
    zh: '已完成按最近更新排序',
    en: 'Order completed by recency'
  },
  'header.sortAsc': { zh: '升序（点击切换降序）', en: 'Ascending (click for descending)' },
  'header.sortDesc': { zh: '降序（点击切换升序）', en: 'Descending (click for ascending)' },
  'header.showSubIssues': { zh: '显示子任务', en: 'Show sub-issues' },
  'header.listOptions': { zh: '列表选项', en: 'List options' },
  'header.boardOptions': { zh: '看板选项', en: 'Board options' },
  'header.nestedSubIssues': { zh: '子任务层级模式', en: 'Nested sub-issues' },
  'header.nestedMatching': { zh: '仅显示匹配项', en: 'Show matching' },
  'header.nestedAll': { zh: '显示全部', en: 'Show all' },
  'header.showEmptyGroups': { zh: '显示空状态分组', en: 'Show empty groups' },
  'header.showCompleted': { zh: '已完成任务', en: 'Completed issues' },
  'header.completedAll': { zh: '全部显示', en: 'All' },
  'header.completedDay': { zh: '最近 1 天', en: 'Past day' },
  'header.completedWeek': { zh: '最近 1 周', en: 'Past week' },
  'header.completedMonth': { zh: '最近 1 个月', en: 'Past month' },
  'header.completedHidden': { zh: '隐藏已完成', en: 'Hidden' },
  'header.displayProperties': { zh: '显示字段', en: 'Display properties' },
  'header.propId': { zh: 'ID', en: 'ID' },
  'header.propStatus': { zh: '状态', en: 'Status' },
  'header.propAssignee': { zh: '负责人', en: 'Assignee' },
  'header.propPriority': { zh: '优先级', en: 'Priority' },
  'header.propLabels': { zh: '标签', en: 'Labels' },
  'header.propTimeInStatus': { zh: '停留时长', en: 'Time in status' },
  'header.propRepo': { zh: '仓库', en: 'Repo' },
  'header.propComments': { zh: '评论', en: 'Comments' },
  'header.propUpdated': { zh: '更新时间', en: 'Updated' },
  'header.propAgent': { zh: 'Agent', en: 'Agent' },
  'header.propPullRequests': { zh: 'PR', en: 'PRs' },
  'filter.addFilter': { zh: '添加筛选条件...', en: 'Add Filter...' },
  'filter.fieldStatus': { zh: '状态', en: 'Status' },
  'filter.fieldPriority': { zh: '优先级', en: 'Priority' },
  'filter.fieldAssignee': { zh: '负责人', en: 'Assignee' },
  'filter.fieldAgent': { zh: 'Agent', en: 'Agent' },
  'filter.fieldAgentStatus': { zh: 'Agent 状态', en: 'Agent Session' },
  'filter.fieldLabel': { zh: '标签', en: 'Labels' },
  'filter.fieldIssueType': { zh: '任务层级', en: 'Issue type' },
  'filter.fieldRepo': { zh: '仓库', en: 'Repository' },
  'filter.fieldUpdated': { zh: '更新时间', en: 'Updated' },
  'filter.fieldContent': { zh: '关键词内容', en: 'Content' },
  'filter.typeParent': { zh: '父任务', en: 'Parent issue' },
  'filter.typeSubIssue': { zh: '子任务', en: 'Sub-issue' },
  'filter.typeHasSubs': { zh: '包含子任务', en: 'Has sub-issues' },
  'filter.updated24h': { zh: '最近 24 小时', en: 'Past 24 hours' },
  'filter.updated7d': { zh: '最近 1 周', en: 'Past week' },
  'filter.updated30d': { zh: '最近 1 个月', en: 'Past month' },
  'filter.agentAny': { zh: '任意 Agent', en: 'Any agent' },
  'filter.agentNone': { zh: '无 Agent', en: 'No agent' },
  'filter.contentContains': { zh: '内容包含 “{q}”', en: 'Content contains "{q}"' },
  'filter.contentPrompt': { zh: '输入关键词后回车筛选标题、#编号或正文', en: 'Type keyword and press Enter' },
  'filter.opIs': { zh: '是', en: 'is' },
  'filter.opIsNot': { zh: '不是', en: 'is not' },
  'filter.opContains': { zh: '包含', en: 'contains' },
  'filter.opNotContains': { zh: '不包含', en: 'excludes' },
  'filter.opToggleTooltip': { zh: '点击切换 包含 / 排除', en: 'Click to toggle is / is not' },
  'filter.addMoreTooltip': { zh: '继续添加筛选条件 (F)', en: 'Add another filter (F)' },
  'filter.noMatches': { zh: '没有匹配的筛选条件', en: 'No matching filters' },
  'filter.hiddenCount': {
    zh: '已通过筛选隐藏 {count} 条任务',
    en: '{count} issues hidden by filters'
  },
  'filter.clearFilters': { zh: '清除筛选', en: 'Clear Filters' },
  'header.themeLabel': { zh: '主题', en: 'Theme' },
  'header.themeAuto': { zh: '自动', en: 'Auto' },
  'header.themeLight': { zh: '浅色', en: 'Light' },
  'header.themeDark': { zh: '深色', en: 'Dark' },
  'header.fontLabel': { zh: '字号', en: 'Font' },
  'header.fontSm': { zh: '小', en: 'S' },
  'header.fontMd': { zh: '中', en: 'M' },
  'header.fontLg': { zh: '大', en: 'L' },
  'header.toggleRightPanel': { zh: '切换右侧属性栏', en: 'Toggle right panel' },
  'header.allStatuses': { zh: '所有状态', en: 'All statuses' },
  'header.allPriorities': { zh: '所有优先级', en: 'All priorities' },

  // Right-hand Project Properties Panel
  'properties.title': { zh: '属性', en: 'Properties' },
  'properties.status': { zh: '状态', en: 'Status' },
  'properties.completed': { zh: '已完成', en: 'Completed' },
  'properties.inProgress': { zh: '进行中', en: 'In Progress' },
  'properties.priority': { zh: '优先级', en: 'Priority' },
  'properties.lead': { zh: '负责人', en: 'Lead' },
  'properties.dates': { zh: '日期', en: 'Dates' },
  'properties.repo': { zh: '仓库', en: 'Repo' },
  'properties.unboundRepo': { zh: '未绑定默认仓库', en: 'No default repo' },
  'properties.repoTooltip': { zh: '默认承载仓库', en: 'Default target repository' },
  'properties.github': { zh: 'GitHub', en: 'GitHub' },
  'properties.milestones': { zh: '里程碑', en: 'Milestones' },
  'properties.newMilestoneTooltip': { zh: '新建父级里程碑任务', en: 'New parent milestone' },
  'properties.milestonesEmpty': {
    zh: '将带有子任务的父任务作为里程碑，在这里集中追踪阶段进度。',
    en: 'Add milestones to organize work within your project and track stage progress.'
  },
  'properties.milestonesShowMore': { zh: '展开其余 {count} 个', en: 'Show {count} more' },
  'properties.milestonesShowLess': { zh: '收起', en: 'Show less' },
  'properties.progress': { zh: '进度', en: 'Progress' },
  'properties.scope': { zh: '总数', en: 'Scope' },
  'properties.started': { zh: '进行中', en: 'Started' },
  'properties.completedMetric': { zh: '已完成', en: 'Completed' },
  'properties.target': { zh: '目标', en: 'Target' },
  'properties.assignees': { zh: '经办人', en: 'Assignees' },
  'properties.labels': { zh: '标签', en: 'Labels' },
  'properties.pctOfTotal': { zh: '{pct}% · 共 {total}', en: '{pct}% of {total}' },
  'properties.activity': { zh: '动态', en: 'Activity' },
  'properties.seeAll': { zh: '全部', en: 'See all' },
  'properties.createdProject': {
    zh: '{login} 创建了项目 · {date}',
    en: '{login} created the project · {date}'
  },
  'properties.createdVerb': {
    zh: '创建了项目 · {date}',
    en: 'created the project · {date}'
  },

  // Project Overview
  'overview.updatedAt': { zh: '更新于 {date}', en: 'Updated {date}' },
  'overview.writeUpdate': { zh: '发布项目进展更新', en: 'Write project update' },
  'overview.description': { zh: '项目说明', en: 'Description' },
  'overview.descPlaceholder': {
    zh: '输入项目目标、对应本机目录或维护说明...',
    en: 'Add project goals, local workspace paths, or maintenance notes...'
  },
  'overview.saveDesc': { zh: '保存说明', en: 'Save' },
  'overview.descEmpty': {
    zh: '点击添加项目描述、上下文路径或验收说明...',
    en: 'Click to add project description, workspace context, or notes...'
  },
  'overview.milestonesEmpty': {
    zh: '暂无带子任务的父级里程碑；在「任务」中添加子任务后会自动汇总进度。',
    en: 'No parent milestones with sub-issues yet. Add sub-issues in Issues to track progress.'
  },
  'overview.milestoneBadge': { zh: '里程碑', en: 'Milestone' },

  // Project Activity
  'activity.update': { zh: '进展更新', en: 'Update' },
  'activity.healthTooltip': { zh: '点击切换项目状态健康度', en: 'Click to cycle project health' },
  'activity.onTrack': { zh: '进展顺利', en: 'On track' },
  'activity.atRisk': { zh: '存在风险', en: 'At risk' },
  'activity.offTrack': { zh: '已偏离', en: 'Off track' },
  'activity.placeholder': { zh: '记录本次项目进展与风险同步...', en: 'Write a project update...' },
  'activity.scopeValue': {
    zh: '{scope} 个任务 · {started} 进行中',
    en: '{scope} issues · {started} started'
  },
  'activity.postUpdate': { zh: '发布更新', en: 'Post update' },
  'activity.recentIssues': { zh: '最近任务动态', en: 'Recent issue activity' },

  // Issue List View
  'list.emptyTitle': { zh: '当前视图下没有匹配的任务', en: 'No matching issues in this view' },
  'list.emptyHint': {
    zh: '可以在顶部「视图」中开启已完成任务，或点击右上角「新建任务」创建',
    en: 'Enable Completed issues in Display options, or click New issue to create one'
  },
  'list.priorityTooltip': {
    zh: '优先级：{label}（点击选择）',
    en: 'Priority: {label} (click to change)'
  },
  'list.assigneeTooltip': {
    zh: '负责人: {login}（点击切换 / A）',
    en: 'Assignee: {login} (click to change / A)'
  },
  'list.unassignedTooltip': { zh: '点击指派负责人 (A)', en: 'Assign owner (A)' },
  'list.newInGroupTooltip': { zh: '在 {group} 下新建任务', en: 'New issue in {group}' },
  'list.add': { zh: '添加', en: 'Add' },

  // Issue Board View
  'board.collapseTooltip': { zh: '折叠到隐藏列', en: 'Collapse column' },
  'board.newInColTooltip': { zh: '在 {col} 新建任务', en: 'New issue in {col}' },
  'board.assigneeTooltip': { zh: '负责人: {login}', en: 'Assignee: {login}' },
  'board.unassignedTooltip': { zh: '点击指派负责人', en: 'Assign owner' },
  'board.hiddenColumns': { zh: '已隐藏列', en: 'Hidden columns' },
  'board.expandColTooltip': {
    zh: '点击展开此列，或将卡片拖入此状态',
    en: 'Click to expand column, or drop a card here'
  },
  'board.noIssues': { zh: '暂无任务', en: 'No issues' },

  // Issue Detail Drawer
  'drawer.backToList': { zh: '返回列表 (Esc)', en: 'Back to list (Esc)' },
  'drawer.prevIssue': { zh: '上一条', en: 'Previous issue' },
  'drawer.nextIssue': { zh: '下一条', en: 'Next issue' },
  'drawer.editTitleTooltip': { zh: '点击编辑标题', en: 'Click to edit title' },
  'drawer.assignTooltip': { zh: '点击指派负责人 (A)', en: 'Click to assign (A)' },
  'drawer.assignLabel': { zh: '指派', en: 'Assign' },
  'drawer.subIssueOf': { zh: '属于子任务', en: 'Sub-issue of' },
  'drawer.addSubIssues': { zh: '添加子任务', en: 'Add sub-issues' },
  'drawer.mergeConflicts': { zh: '合并冲突', en: 'Merge conflicts' },
  'drawer.subIssues': { zh: '子任务', en: 'Sub-issues' },
  'drawer.showAllSubs': { zh: '显示全部子任务', en: 'Show all sub-issues' },
  'drawer.hideCompletedSubs': { zh: '隐藏已完成子任务', en: 'Hide completed sub-issues' },
  'drawer.addSubIssue': { zh: '新增子任务', en: 'Add sub-issue' },
  'drawer.allSubsDoneHint': {
    zh: '所有子任务已完成（点击右上角筛选图标可全部显示）',
    en: 'All sub-issues completed (toggle the filter icon to show all)'
  },
  'drawer.subIssuePlaceholder': {
    zh: '输入子任务标题，回车创建...',
    en: 'Sub-issue title, press Enter to create...'
  },
  'drawer.descPlaceholder': {
    zh: '支持 Markdown 与 GFM 复选框...',
    en: 'Supports Markdown and GFM checkboxes...'
  },
  'drawer.noDesc': { zh: '暂无详细描述，点击编辑补充...', en: 'No description yet. Click Edit to add...' },
  'drawer.description': { zh: '描述', en: 'Description' },
  'drawer.pullRequests': { zh: '关联 PR', en: 'Pull Requests' },
  'drawer.openPrTooltip': { zh: '在 GitHub 中打开 PR', en: 'Open PR in GitHub' },
  'drawer.checksPassed': { zh: 'CI 检查通过', en: 'Checks passed' },
  'drawer.checksFailed': { zh: 'CI 检查失败', en: 'Checks failed' },
  'drawer.checksPending': { zh: 'CI 检查运行中', en: 'Checks pending' },
  'drawer.draft': { zh: '草稿', en: 'Draft' },
  'drawer.readyForReview': { zh: '标为可审查', en: 'Ready for review' },
  'drawer.conflictDisabled': {
    zh: '存在合并冲突，请先在仓库中解决冲突',
    en: 'Merge conflicts detected; resolve conflicts in the repo first'
  },
  'drawer.mergeWithMethod': {
    zh: '使用 {method} 合并 PR #{number}',
    en: 'Merge PR #{number} using {method}'
  },
  'drawer.switchMergeMethod': { zh: '切换合并方式', en: 'Change merge method' },
  'drawer.mergeMethodMerge': { zh: '创建合并提交 (Merge)', en: 'Create a merge commit' },
  'drawer.mergeMethodMergeDesc': {
    zh: '保留分支完整提交历史（默认）',
    en: 'Keep full branch commit history (default)'
  },
  'drawer.mergeMethodSquash': { zh: '压缩并合并 (Squash)', en: 'Squash and merge' },
  'drawer.mergeMethodSquashDesc': {
    zh: '压缩为 1 条干净提交记录',
    en: 'Combine commits into one clean commit'
  },
  'drawer.mergeMethodRebase': { zh: '变基并合并 (Rebase)', en: 'Rebase and merge' },
  'drawer.mergeMethodRebaseDesc': {
    zh: '线性重放各条提交，无 merge 节点',
    en: 'Replay commits linearly without a merge commit'
  },
  'drawer.merged': { zh: '已合并', en: 'Merged' },
  'drawer.closed': { zh: '已关闭', en: 'Closed' },
  'drawer.activitySection': { zh: '讨论与动态', en: 'Activity' },
  'drawer.refreshActivity': { zh: '刷新讨论与动态', en: 'Refresh activity' },
  'drawer.activityPaused': { zh: '限流中，{time} 恢复', en: 'Rate limited until {time}' },
  'drawer.activityFailed': { zh: '未能更新', en: 'Could not update' },
  'drawer.viewCommentOnGithub': { zh: '在 GitHub 中查看评论', en: 'View comment on GitHub' },
  'drawer.commentPlaceholder': {
    zh: '发表评论、验收反馈或补充说明...',
    en: 'Leave a comment or review note...'
  },
  'drawer.sendHint': { zh: '⌘ Enter 发送', en: '⌘ Enter to send' },
  'drawer.sendComment': { zh: '发送评论', en: 'Send comment' },
  'drawer.backToProject': { zh: '返回项目', en: 'Back to project' },
  'drawer.openIssueInGithub': { zh: '在 GitHub 中打开任务', en: 'Open Issue in GitHub' },
  'drawer.propertiesTitle': { zh: '属性', en: 'Properties' },
  'drawer.project': { zh: '所属项目', en: 'Project' },
  'drawer.repository': { zh: '所属仓库', en: 'Repository' },
  'drawer.parentIssue': { zh: '父任务', en: 'Parent issue' },
  'drawer.emptyLabels': { zh: '暂无标签', en: 'No labels' },

  // Create Issue Modal
  'createIssue.title': { zh: '新建任务', en: 'New Issue' },
  'createIssue.titlePlaceholder': { zh: '任务标题...', en: 'Issue title...' },
  'createIssue.bodyPlaceholder': {
    zh: '补充描述、验收条件或 Agent 会话链接（支持 Markdown）...',
    en: 'Add description, acceptance criteria, or agent session link (Markdown)...'
  },
  'createIssue.targetRepo': { zh: '目标仓库', en: 'Repository' },
  'createIssue.parentIssue': { zh: '父任务（可选）', en: 'Parent issue (optional)' },
  'createIssue.noParent': { zh: '无（顶级任务）', en: 'None (top-level)' },
  'createIssue.status': { zh: '状态', en: 'Status' },
  'createIssue.priority': { zh: '优先级', en: 'Priority' },
  'createIssue.noWritableRepo': {
    zh: '当前账号暂无可写入仓库，请先在设置中绑定或新建一个仓库。',
    en: 'No writable repo found for this account. Link or create one in Settings.'
  },
  'createIssue.submit': { zh: '创建任务', en: 'Create Issue' },

  // Create Project Modal
  'workspace.noPrivate': { zh: '暂无工作区', en: 'No workspaces yet' },
  'workspace.missing': { zh: '{name} 路径失效', en: 'Missing path for {name}' },
  'workspace.repairError': { zh: '目录不可用或仓库不匹配，请重新选择。', en: 'Folder unavailable or repository mismatch. Choose again.' },
  'createProject.title': { zh: '新建', en: 'New' },
  'createProject.scanning': { zh: '正在扫描目录与仓库…', en: 'Scanning folder and repositories…' },
  'createProject.submitting': { zh: '正在创建…', en: 'Creating…' },

  // Settings Modal
  'settings.title': { zh: '偏好设置', en: 'Settings' },
  'settings.closeTitle': { zh: '关闭设置', en: 'Close settings' },
  'settings.tabHosts': { zh: '宿主插件', en: 'Host plugins' },
  'settings.short.hosts': { zh: '插件', en: 'Plugins' },
  'settings.short.dispatch': { zh: 'Worker', en: 'Workers' },
  'settings.short.accounts': { zh: '账号', en: 'GitHub' },
  'settings.short.appearance': { zh: '外观', en: 'Theme' },
  'settings.hostTitle': { zh: 'Workstream 宿主插件', en: 'Workstream plugins' },
  'settings.hostWorking': { zh: '处理中…', en: 'Working…' },
  'settings.hostSync': { zh: '同步', en: 'Sync' },
  'settings.hostReady': { zh: '{host} 插件已就绪', en: '{host} plugin ready' },
  'settings.hostFailed': {
    zh: '未能更新插件状态，显示的是上次结果。请重新检测。',
    en: 'Could not update plugins. Refresh to get the latest status.'
  },
  'settings.hostVersions': {
    zh: '本机 {installed} · 内置 {source} · 符号链接 {count}',
    en: 'Local {installed} · Bundled {source} · Symlinks {count}'
  },
  'settings.hostReason.ready': { zh: '文件完整', en: 'Files verified' },
  'settings.hostReason.missing': { zh: '未找到本地插件。', en: 'Local plugin not found.' },
  'settings.hostReason.version_mismatch': { zh: '插件版本不一致。', en: 'Plugin versions differ.' },
  'settings.hostReason.wrong_target': { zh: '链接目标不符或目录已被占用。', en: 'Wrong link target or directory already in use.' },
  'settings.hostReason.unsafe_link': { zh: '检测到不安全的路径，已停止操作。', en: 'Stopped because a path is unsafe.' },
  'settings.hostReason.invalid_manifest': { zh: '缺少有效的插件清单。', en: 'Missing or invalid plugin manifest.' },
  'settings.hostReason.invalid_installation': { zh: '安装记录无效。', en: 'Invalid installation record.' },
  'settings.hostReason.missing_files': { zh: '插件文件缺失。', en: 'Missing plugin files.' },
  'settings.hostReason.node_unavailable': { zh: '未找到可执行的 Node.js，请安装后重新检测。', en: 'Install Node.js and refresh to generate the connector.' },
  'settings.hostReason.io_error': { zh: '读写失败，请检查目录权限。', en: 'Cannot access files. Check directory permissions.' },
  'settings.hostReason.claude_unavailable': { zh: '请先安装 Claude Code CLI。', en: 'Install the Claude Code CLI first.' },
  'settings.hostReason.marketplace_conflict': { zh: '已有安装来自其他市场或作用域，请在 Claude Code 中检查。', en: 'Check the existing marketplace or installation scope in Claude Code.' },
  'settings.hostReason.install_failed': { zh: 'Claude Code 未能完成安装，请检查插件市场后重试。', en: 'Claude Code could not finish installation. Check the marketplace and retry.' },
  'settings.workerConfirm': { zh: '安装 {agent}', en: 'Install {agent}' },
  'settings.workerInstalling': { zh: '正在安装，请稍后重新检测', en: 'Installing. Refresh shortly.' },
  'settings.workerInstallFailed': { zh: '安装失败', en: 'Installation failed' },
  'settings.copyFailed': { zh: '未能写入剪贴板，请重试', en: 'Clipboard unavailable. Try again.' },
  'settings.workerCount': { zh: 'Worker CLI · {count} 可用', en: 'Worker CLIs · {count} ready' },
  'settings.workerInstall': { zh: '安装选项', en: 'Install options' },
  'settings.workerFailed': { zh: 'Worker CLI 操作失败，请重试', en: 'Worker CLI action failed. Try again.' },
  'settings.accountCount': { zh: 'GitHub · {count} 个账号与配额', en: 'GitHub · {count} accounts & quota' },
  'settings.usageEmpty': { zh: '暂无用量，请检查账号是否启用。', en: 'No usage data. Check for enabled accounts.' },
  'settings.usageUnknown': { zh: '暂时无法获取配额', en: 'Quota unavailable' },
  'settings.tabAppearance': { zh: '外观与语言', en: 'Appearance & Language' },
  'settings.tabAccounts': { zh: 'GitHub 账号与配额', en: 'GitHub & quota' },
  'settings.appearanceTitle': { zh: '外观与语言', en: 'Appearance & Language' },
  'settings.themeTitle': { zh: '主题模式', en: 'Theme' },
  'settings.themeSystem': { zh: '跟随系统', en: 'System' },
  'settings.themeLight': { zh: '浅色', en: 'Light' },
  'settings.themeDark': { zh: '深色', en: 'Dark' },
  'settings.langTitle': { zh: '界面语言', en: 'Language' },
  'settings.langSystem': { zh: '跟随系统', en: 'System' },
  'settings.densityTitle': { zh: '字体与行密度', en: 'Font & Density' },
  'settings.densitySm': { zh: '紧凑 小', en: 'Compact' },
  'settings.densityMd': { zh: '标准 中', en: 'Default' },
  'settings.densityLg': { zh: '舒适 大', en: 'Relaxed' },
  'settings.accountsTitle': { zh: 'GitHub 账号与配额', en: 'GitHub accounts & quota' },
  'settings.removePatTooltip': { zh: '移除 PAT 账号', en: 'Remove PAT account' },
  'settings.rateLimited': {
    zh: 'GitHub 限流中，同步已暂停，预计 {time} 自动恢复',
    en: 'GitHub rate limit reached. Sync is paused and resumes around {time}.'
  },
  'settings.syncErrorPrefix': { zh: '同步报错：{msg}', en: 'Sync error: {msg}' },
  'settings.patPlaceholder': {
    zh: '添加 GitHub PAT Token（需 repo 权限）...',
    en: 'Add GitHub PAT Token (requires repo scope)...'
  },
  'settings.usageTitle': { zh: 'GitHub API 用量', en: 'GitHub API usage' },
  'settings.usageResets': { zh: '{time} 重置', en: 'resets {time}' },
  'settings.usageRail': { zh: 'Rail {points}', en: 'Rail {points}' },
  'settings.usageSource.startup': { zh: '启动', en: 'launch' },
  'settings.usageSource.focus': { zh: '切回窗口', en: 'window focus' },
  'settings.usageSource.nav_switch': { zh: '切换页面', en: 'switching views' },
  'settings.usageSource.manual': { zh: '手动刷新', en: 'manual refresh' },
  'settings.usageSource.poll': { zh: '定时检查', en: 'background check' },
  'settings.usageSource.resume': { zh: '限流恢复', en: 'after a limit' },
  'settings.usageSource.issue': { zh: '打开任务', en: 'opening issues' },
  'settings.usageSource.write': { zh: '保存修改', en: 'saving changes' },
  'settings.usageSource.merge': { zh: '合并 PR', en: 'merging PRs' },
  'settings.usageSource.account': { zh: '账号同步', en: 'account sync' },
  'settings.usageSource.other': { zh: '其他', en: 'other' },
  'settings.addPatBtn': { zh: '添加', en: 'Add' },

  // Command Palette
  'cmd.scopeAll': { zh: '全部', en: 'All' },
  'cmd.scopeAllPlaceholder': {
    zh: '搜索任务、项目或快捷指令...',
    en: 'Search issues, projects, or commands...'
  },
  'cmd.scopeIssuesPlaceholder': {
    zh: '按标题、#编号或仓库搜索任务...',
    en: 'Search issues by title, #number, or repo...'
  },
  'cmd.scopeProjectsPlaceholder': { zh: '搜索项目...', en: 'Search GitHub Projects...' },
  'cmd.scopeCommands': { zh: '指令', en: 'Commands' },
  'cmd.scopeCommandsPlaceholder': {
    zh: '搜索视图、主题、语言、字号或窗口控制...',
    en: 'Search views, themes, language, font size, or window actions...'
  },
  'cmd.scopeBtnTooltip': { zh: '切换搜索范围 (Tab)', en: 'Switch scope (Tab)' },
  'cmd.clearSearch': { zh: '清空搜索', en: 'Clear search' },
  'cmd.noResults': { zh: '未找到匹配结果', en: 'No matching results' },
  'cmd.quickActions': { zh: '快捷操作', en: 'Commands' },
  'cmd.recentUpdates': { zh: '最近更新', en: 'Recent issues' },
  'cmd.footerHint': { zh: 'Tab 切换范围 · ↵ 确认', en: 'Tab switch scope · ↵ confirm' },
  'cmd.newIssue': { zh: '新建任务', en: 'New Issue' },
  'cmd.newProject': {
    zh: '新建项目（同步到 GitHub）',
    en: 'New Project (Sync to GitHub)'
  },
  'cmd.switchToList': { zh: '切换到列表视图', en: 'Switch to List view' },
  'cmd.switchToBoard': { zh: '切换到看板视图', en: 'Switch to Board view' },
  'cmd.refresh': { zh: '刷新当前视图', en: 'Refresh current view' },
  'cmd.themeSystem': { zh: '主题：跟随 macOS 系统', en: 'Theme: Follow macOS system' },
  'cmd.themeLight': { zh: '主题：浅色模式', en: 'Theme: Light' },
  'cmd.themeDark': { zh: '主题：深色模式', en: 'Theme: Dark' },
  'cmd.langSystem': { zh: '语言：跟随系统', en: 'Language: Follow system' },
  'cmd.langZh': { zh: '语言：切换为简体中文', en: 'Language: Switch to Chinese (中文)' },
  'cmd.langEn': { zh: '语言：切换为 English', en: 'Language: Switch to English' },
  'cmd.cycleFont': {
    zh: '循环切换字体大小（当前：{size}）',
    en: 'Cycle font size (current: {size})'
  },
  'cmd.togglePin': { zh: '切换窗口置顶悬浮', en: 'Toggle always on top' },
  'cmd.detach': { zh: '取消贴附 ({app})', en: 'Detach from {app}' },
  'cmd.toggleCompact': {
    zh: '切换窄栏伴随模式 (430px / 1240px)',
    en: 'Toggle companion width (430px / 1240px)'
  },

  // Dock Popover
  'dock.attachedTo': { zh: '已贴附到 {app}', en: 'Attached to {app}' },
  'dock.attachTooltip': { zh: '贴附到指定 App 窗口侧边', en: 'Attach beside a target app window' },
  'dock.attachLabel': { zh: '贴附', en: 'Attach' },
  'dock.header': { zh: '贴附到指定 App', en: 'Attach to App' },
  'dock.detach': { zh: '取消贴附', en: 'Detach' },
  'dock.chooseWindow': { zh: '选择窗口', en: 'Choose window' },
  'dock.filterPlaceholder': { zh: '筛选运行中的应用...', en: 'Filter running apps...' },
  'dock.clearFilter': { zh: '清空筛选', en: 'Clear filter' },
  'dock.refreshTooltip': { zh: '刷新应用列表', en: 'Refresh running apps' },
  'dock.loadingApps': { zh: '正在读取运行中的应用...', en: 'Reading running apps...' },
  'dock.noMatchingApps': { zh: '未找到匹配应用', en: 'No matching apps' },
  'dock.visible': { zh: '可见', en: 'Visible' },
  'dock.side': { zh: '贴附方向', en: 'Dock side' },
  'dock.sideLeft': { zh: '左侧', en: 'Left' },
  'dock.sideRight': { zh: '右侧', en: 'Right' },
  'dock.autoFit': { zh: '自动腾出空间', en: 'Auto-fit target' },
  'dock.autoHide': { zh: '随目标 App 显隐', en: 'Auto-hide with target' },
  'dock.axTitle': { zh: '辅助功能权限', en: 'Accessibility' },
  'dock.axGranted': { zh: '已授权', en: 'Granted' },
  'dock.axHint': { zh: '授权辅助功能可实时跟随', en: 'Grant Accessibility to track smoothly' },
  'dock.axGrantBtn': { zh: '去授权', en: 'Grant' },

  // Pickers & Popovers
  'picker.changeStatus': { zh: '更改状态', en: 'Change status' },
  'picker.statusPlaceholder': { zh: '更改状态...', en: 'Change status...' },
  'picker.noMatchingStatus': { zh: '未找到匹配状态', en: 'No matching status' },
  'picker.priorityPlaceholder': { zh: '更改优先级...', en: 'Change priority...' },
  'picker.noMatchingPriority': { zh: '未找到匹配优先级', en: 'No matching priority' },
  'picker.assigneePlaceholder': { zh: '搜索或指派负责人...', en: 'Assign to...' },
  'picker.noMatchingAssignee': { zh: '未找到匹配成员', en: 'No matching member' },
  'picker.subIssuePlaceholder': { zh: '搜索子任务...', en: 'Search sub-issues...' },
  'picker.noMatchingSubIssue': { zh: '未找到匹配子任务', en: 'No matching sub-issues' },
  'picker.collapseInlineSubs': { zh: '在列表中折叠子任务', en: 'Collapse sub-issues inline' },
  'picker.expandInlineSubs': { zh: '在列表中展开子任务', en: 'Expand sub-issues inline' },
  'picker.navigation': { zh: '快捷跳转', en: 'Navigation' },
  'picker.githubUser': { zh: 'GitHub 用户', en: 'GitHub user' },

  // StatusIcons & AgentBadge
  'icon.priority': { zh: '优先级: {label}', en: 'Priority: {label}' },
  'icon.setPriority': { zh: '设置优先级', en: 'Set priority' },
  'icon.subProgress': {
    zh: '子任务进度: {completed}/{total}（点击展开/收起）',
    en: 'Sub-issues: {completed}/{total} (click to toggle)'
  },
  'agent.running': { zh: '运行中', en: 'Running' },
  'agent.review': { zh: '待验收', en: 'In Review' },
  'agent.idle': { zh: '等待中', en: 'Idle' },
  'agent.done': { zh: '已完成', en: 'Done' },
  'agent.openSession': { zh: '打开 {label}{suffix}', en: 'Open {label}{suffix}' },
  'agent.statusSuffix': { zh: '（{status}）', en: ' ({status})' },

  // Context Menu & Toast
  'contextMenu.dispatchAgent': { zh: '派发到 Agent TUI...', en: 'Dispatch to Agent TUI...' },
  'contextMenu.cleanupWorktree': { zh: '清理隔离 Worktree', en: 'Clean up Worktree' },
  'contextMenu.copyLink': { zh: '复制链接', en: 'Copy link' },
  'contextMenu.copyForAgent': { zh: '复制给 Agent', en: 'Copy for Agent' },
  'contextMenu.openInGithub': { zh: '在 GitHub 中打开', en: 'Open in GitHub' },
  'toast.copiedLink': { zh: '已复制任务链接', en: 'Copied issue link' },
  'toast.copiedForAgent': { zh: '已复制给 Agent', en: 'Copied prompt for Agent' },
  'toast.dispatchedToAgent': {
    zh: '已在 {terminal} 为 #{number} 打开 {agent}',
    en: 'Opened {agent} for #{number} in {terminal}'
  },
  'toast.agentInstallStarted': {
    zh: '已在 {terminal} 启动 {agent} 安装',
    en: 'Started installing {agent} in {terminal}'
  },
  'toast.agentInstalledDetected': {
    zh: '{agent} 已安装可用，现在可以直接派发',
    en: '{agent} is now installed and ready to dispatch'
  },
  'toast.worktreeCleaned': {
    zh: '已清理 #{number} 的隔离 Worktree',
    en: 'Cleaned up worktree for #{number}'
  },
  'toast.worktreeDirtyWarning': {
    zh: 'Worktree 存在 {count} 处未提交改动，请在详情页或设置中确认强制清理',
    en: 'Worktree has {count} uncommitted changes — confirm force cleanup in Issue Details or Settings'
  },
  'toast.worktreeRemoveFailed': {
    zh: '无法清理 Worktree（目录与分支已保留）：{error}',
    en: 'Could not remove worktree (files & branch preserved): {error}'
  },
  'toast.worktreeLocked': {
    zh: '已冻结 #{number} 的 Worktree（禁止被自动或误删）',
    en: 'Frozen worktree for #{number} (protected from removal)'
  },
  'toast.worktreeUnlocked': {
    zh: '已取消 #{number} 的手动冻结',
    en: 'Cleared the manual hold on worktree #{number}'
  },
  'toast.worktreesAutoCleaned': {
    zh: '已自动清理 {count} 个已完结的干净 Worktree（{issues}）',
    en: 'Auto-cleaned {count} completed clean worktree(s) ({issues})'
  },
  'toast.worktreesBatchCleaned': {
    zh: '已清理 {removed} 个已完结 Worktree',
    en: 'Cleaned {removed} completed worktree(s)'
  },
  'toast.worktreesBatchPartial': {
    zh: '已清理 {removed} 个，跳过 {skipped} 个（存在未提交或未推送改动）',
    en: 'Cleaned {removed}, skipped {skipped} with uncommitted or unpushed changes'
  },
  'toast.worktreesBatchNone': {
    zh: '没有可安全清理的已完结 Worktree（跳过 {skipped} 个有未提交或未推送改动）',
    en: 'No clean completed worktrees to remove (skipped {skipped} with uncommitted or unpushed changes)'
  },
  'toast.repoBound': {
    zh: '已绑定本地仓库目录：{path}',
    en: 'Bound local clone: {path}'
  },
  'toast.syncCooldown': {
    zh: '刚刚已同步，{sec} 秒后再试',
    en: 'Just synced — try again in {sec}s'
  },
  'toast.syncListOnly': {
    zh: 'GitHub 同步未完全成功，请稍后重试',
    en: 'GitHub sync did not fully complete — try again soon'
  },
  'toast.syncRateLimited': {
    zh: 'GitHub 限流中，预计 {time} 后恢复',
    en: 'GitHub rate-limited until {time}'
  },

  // Project Properties Local Repo
  'properties.localDir': { zh: '本地目录', en: 'Local dir' },
  'properties.bindLocalDir': { zh: '绑定本地目录...', en: 'Bind local clone...' },
  'properties.changeLocalDir': { zh: '更换本地目录', en: 'Change local clone' },
  'properties.clearLocalDir': { zh: '解除本地目录绑定', en: 'Unbind local clone' },

  // Dispatch Modal & Worktree Lifecycle
  'dispatch.title': { zh: '派发到 Coding Agent TUI', en: 'Dispatch to Agent TUI' },
  'dispatch.closeTitle': { zh: '关闭派发弹窗', en: 'Close dispatch modal' },
  'dispatch.localRepoLabel': { zh: '本地 Git 仓库', en: 'Local Git repository' },
  'dispatch.localRepoUnbound': {
    zh: '选择本机已 clone 的 {repo} 根目录（只需绑定一次；不限当前分支，不会改动该目录文件）。',
    en: 'Select your local {repo} clone folder (bound once; current branch & uncommitted files stay untouched).'
  },
  'dispatch.bindDirBtn': { zh: '绑定仓库目录...', en: 'Bind repo folder...' },
  'dispatch.changeDirBtn': { zh: '更换', en: 'Change' },
  'dispatch.remoteMismatch': {
    zh: '警告：所选目录 origin 指向 {remote}，与 {repo} 不一致，但仍可继续使用。',
    en: 'Warning: origin remote points to {remote} instead of {repo}, you can still proceed.'
  },
  'dispatch.invalidGitRepo': {
    zh: '所选目录不是有效的 Git 仓库：{err}',
    en: 'Selected folder is not a valid git repository: {err}'
  },
  'dispatch.worktreeLabel': { zh: '隔离 Worktree', en: 'Isolated worktree' },
  'dispatch.worktreeReused': { zh: '复用已有 Worktree', en: 'Reusing worktree' },
  'dispatch.worktreeNew': { zh: '新建隔离 Worktree', en: 'New isolated worktree' },
  'dispatch.worktreeSafeHint': {
    zh: '自动基于默认分支（如 origin/main）创建独立工作区，不会切换或修改主目录的分支与文件。',
    en: 'Branches cleanly from the default branch (e.g. origin/main) in an isolated folder without touching your main clone.'
  },
  'dispatch.bindFirstHint': {
    zh: '请先在上方绑定本地仓库目录',
    en: 'Bind a local repository folder above to dispatch'
  },
  'dispatch.agentLabel': { zh: '目标 Agent CLI', en: 'Target Agent CLI' },
  'dispatch.refreshEnvBtn': { zh: '重新检测', en: 'Refresh' },
  'dispatch.notInstalledDoubleClick': {
    zh: '{binary}（未安装，双击安装）',
    en: '{binary} (not installed — double-click to install)'
  },
  'dispatch.agentNotFound': {
    zh: '当前 PATH 未检测到 {binary}，可双击上方卡片或点击右侧按钮先安装。',
    en: '{binary} was not found in PATH. Double-click the card above or click Install first.'
  },
  'dispatch.installBtn': { zh: '安装 {agent}', en: 'Install {agent}' },
  'dispatch.installingWatchHint': {
    zh: '正在等待 {agent} 安装完成，装好后将自动变为可用...',
    en: 'Waiting for {agent} installation to finish — status will update automatically...'
  },
  'dispatch.installConfirmTitle': { zh: '安装 {agent}', en: 'Install {agent}' },
  'dispatch.installConfirmDesc': {
    zh: '将在 {terminal} 中打开独立终端执行官方安装命令。此操作仅安装 CLI，不会创建 Worktree 或派发当前任务。',
    en: 'Opens a separate tab in {terminal} to run the official installer. This will not create a worktree or dispatch this issue.'
  },
  'dispatch.installCommandLabel': { zh: '官方安装命令', en: 'Official install command' },
  'dispatch.installCopyCmd': { zh: '复制命令', en: 'Copy' },
  'dispatch.installCopiedCmd': { zh: '已复制', en: 'Copied' },
  'dispatch.installDocsLink': { zh: '查看官方文档', en: 'Official docs' },
  'dispatch.installConfirmBtn': { zh: '在 {terminal} 中安装', en: 'Install in {terminal}' },
  'dispatch.terminalLabel': { zh: '目标终端', en: 'Target terminal' },
  'dispatch.notInstalled': { zh: '未安装', en: 'Not found' },
  'dispatch.promptLabel': { zh: '初始派发提示词', en: 'Dispatch Prompt' },
  'dispatch.resetPrompt': { zh: '重置默认', en: 'Reset' },
  'dispatch.pasteInTuiHint': {
    zh: '提示词已自动复制，进 TUI 选好模型后 ⌘V 粘贴 · ⌘↵ 派发',
    en: 'Prompt copied to clipboard — pick model in TUI, then ⌘V · ⌘↵'
  },
  'dispatch.submitBtn': { zh: '派发到 {agent}', en: 'Dispatch to {agent}' },
  'dispatch.submittingBtn': { zh: '正在创建 Worktree...', en: 'Preparing worktree...' },
  'dispatch.issueMissingRepo': {
    zh: '此任务缺少所属 GitHub 仓库信息，无法创建 worktree。',
    en: 'This issue has no GitHub repository metadata.'
  },
  'dispatch.issueDraftNumber': {
    zh: '任务正在同步编号中，请稍候再派发。',
    en: 'Issue number is still syncing; please wait a moment.'
  },
  'dispatch.blockerGuardTitle': {
    zh: '检测到 {count} 个未完成的前置依赖',
    en: '{count} open prerequisite issue(s) blocking this task'
  },
  'dispatch.dispatchBlockerInstead': {
    zh: '改为派发 #{number}',
    en: 'Dispatch #{number} instead'
  },
  'dispatch.openBlockerGithub': {
    zh: '查看 #{number}',
    en: 'Open #{number}'
  },
  'dispatch.blockerOverrideLabel': {
    zh: '我已确认前置依赖尚未完成，仍强制继续派发此任务',
    en: 'I understand open blockers exist — dispatch anyway'
  },
  'dispatch.blockerBlockedHint': {
    zh: '存在未完成前置依赖；请先解决或勾选强制继续',
    en: 'Blocked by open prerequisite(s); resolve first or confirm override'
  },
  'dispatch.preflightBehind': {
    zh: '落后 {base} {count} 次提交',
    en: '{count} behind {base}'
  },
  'dispatch.activeSessionWarning': {
    zh: '检测到该任务当前仍有活跃运行中的 Agent 会话，重复派发前请确认避免冲突。',
    en: 'An active Agent session appears to be running for this issue — verify before opening another.'
  },

  // Issue Detail Drawer Dispatch & Worktree Card
  'list.blockedByShort': { zh: '阻塞 #{number}', en: 'Blocked #{number}' },
  'drawer.blockedByLabel': { zh: '前置依赖', en: 'Blocked by' },
  'drawer.blockerOpen': { zh: '未完成', en: 'Open' },
  'drawer.blockerDone': { zh: '已完结', en: 'Done' },
  'drawer.dispatchBtn': { zh: '派发', en: 'Dispatch' },
  'drawer.dispatchTooltip': {
    zh: '派发到本地 Coding Agent TUI（隔离 Worktree）',
    en: 'Dispatch to local Coding Agent TUI (isolated worktree)'
  },
  'drawer.worktreeTitle': { zh: '隔离 Worktree', en: 'Isolated Worktree' },
  'drawer.worktreeClean': { zh: '工作区干净', en: 'Clean' },
  'drawer.worktreeDirty': { zh: '{count} 项未提交改动', en: '{count} uncommitted' },
  'drawer.worktreeMissing': { zh: '本地目录已缺失', en: 'Directory missing' },
  'drawer.worktreeMergeReady': {
    zh: '清理前请检查工作树中的改动。',
    en: 'Review worktree changes before cleanup.'
  },
  'drawer.openWorktreeTerminal': { zh: '终端', en: 'Terminal' },
  'drawer.openWorktreeFinder': { zh: '访达', en: 'Finder' },
  'drawer.cleanupWorktree': { zh: '清理', en: 'Clean up' },
  'drawer.forceCleanupWorktree': { zh: '强制清理', en: 'Force remove' },
  'drawer.deleteBranchLabel': { zh: '同时删除本地分支', en: 'Also delete local branch' },
  'drawer.confirmReviewedHead': {
    zh: '你已审核 PR #{number} 的这个提交并确认合并吗？\n{oid}',
    en: 'Confirm you reviewed this commit for PR #{number} and want to merge it.\n{oid}'
  },
  'drawer.confirmForceHint': {
    zh: '此工作树有本地改动或未合入的提交。强制清理会丢弃未提交的改动。',
    en: 'This worktree has local changes or unmerged commits. Force cleanup discards uncommitted changes.'
  },
  'drawer.worktreeLockPending': { zh: '等待 Git 冻结', en: 'Git lock pending' },
  'dispatch.dependenciesUnavailable': {
    zh: '本地同步中缺少完整的依赖状态。请刷新项目后再派发。',
    en: 'The local sync is missing dependency state. Refresh the project before dispatch.'
  },
  'drawer.worktreeLocked': { zh: '已冻结', en: 'Frozen' },
  'drawer.freezeWorktree': { zh: '冻结保护', en: 'Freeze' },
  'drawer.unfreezeWorktree': { zh: '解冻', en: 'Unfreeze' },
  'drawer.worktreeAheadHint': { zh: '有 {count} 个未推送本地提交', en: '{count} unpushed local commit(s)' },
  'drawer.worktreeBehindHint': {
    zh: '落后 {base} {count} 个提交',
    en: '{count} commit(s) behind {base}'
  },
  'drawer.confirmForceDirty': { zh: '{count} 项未提交改动', en: '{count} uncommitted changes' },
  'drawer.confirmForceAhead': { zh: '{count} 个未合入提交', en: '{count} unmerged commits' },
  'drawer.confirmForceLocked': { zh: 'Worktree 已冻结保护', en: 'worktree is frozen' },
  'drawer.confirmForceLead': {
    zh: '需强制清理（{reasons}）。再次点击「强制清理」将丢弃并移除。',
    en: 'Force remove required ({reasons}). Click "Force remove" to confirm.'
  },

  // Settings Dispatch Tab
  'settings.tabDispatch': { zh: 'Worker CLI', en: 'Worker CLI' },
  'settings.dispatchTitle': { zh: 'Worker CLI', en: 'Worker CLI' },

  // Pull Requests (Pills, Project Tab & Global Review Queue)
  'prs.checksPass': { zh: 'Checks 通过', en: 'Checks passed' },
  'prs.checksFail': { zh: 'Checks 失败', en: 'Checks failed' },
  'prs.checksPending': { zh: 'Checks 运行中', en: 'Checks pending' },
  'prs.closesIssuesCount': { zh: '关联 {count} 个 Issue', en: 'Closes {count} issue(s)' },
  'prs.hasConflict': { zh: '存在合并冲突', en: 'Merge conflict' },
  'prs.readyToMerge': { zh: '等待合入', en: 'Ready to merge' },
  'prs.filterOpen': { zh: '待合入', en: 'Open' },
  'prs.filterDraft': { zh: '草稿', en: 'Draft' },
  'prs.filterMerged': { zh: '已合并', en: 'Merged' },
  'prs.filterAll': { zh: '全部', en: 'All' },
  'prs.allRepos': { zh: '所有仓库', en: 'All repositories' },
  'prs.searchPlaceholder': {
    zh: '搜索 PR、分支或 #编号...',
    en: 'Filter PRs, branch, #...'
  },
  'prs.refresh': { zh: '从 GitHub 刷新 PR', en: 'Refresh PRs from GitHub' },
  'prs.emptyTitle': { zh: '当前视图暂无 Pull Request', en: 'No pull requests match this view' },
  'prs.emptyGlobalDesc': {
    zh: '来自已关联仓库的 Open / Draft / Merged PR 会自动聚合到这里的统一审阅队列。',
    en: 'Open, draft, and merged pull requests across your synced repositories appear here.'
  },
  'prs.emptyProjectDesc': {
    zh: '此项目关联仓库下暂未检测到符合当前筛选条件的 PR。',
    en: 'No pull requests in this project match the current filter.'
  },
  'prs.groupReady': { zh: '待合入 (Ready to Merge)', en: 'Ready to Merge' },
  'prs.groupDraft': { zh: '草稿 (Draft)', en: 'Draft' },
  'prs.groupMerged': { zh: '已合并 (Merged)', en: 'Merged' },
  'prs.groupClosed': { zh: '已关闭 (Closed)', en: 'Closed' },
  'prs.filesChanged': { zh: '{count} 文件', en: '{count} files' },
  'prs.approved': { zh: '已批准', en: 'Approved' },
  'prs.changesRequested': { zh: '需修改', en: 'Changes requested' },
  'prs.closesLabel': { zh: '关联关闭：', en: 'Closes:' },
  'prs.toggleDetails': { zh: '展开/收起 PR 正文说明', en: 'Toggle PR description' },
  'prs.detailsBtn': { zh: '详情', en: 'Details' },
  'prs.groupByStatus': { zh: '按状态', en: 'By status' },
  'prs.groupByProject': { zh: '按项目', en: 'By project' },
  'prs.hideBots': { zh: '隐藏 Bot', en: 'Hide bots' },
  'prs.unassignedProject': { zh: '未归属项目', en: 'No linked project' },
  'prs.noLinkedIssue': { zh: '未关联 Issue', en: 'No linked issue' },
  'prs.jumpToProjectTooltip': { zh: '跳转到项目「{project}」的 PR 列表', en: 'Open project "{project}" PRs' },

  // User-facing Error Messages


  'error.sync.network': {
    zh: '连接 GitHub 失败，请检查网络或代理后重试',
    en: "Couldn't connect to GitHub. Check your network or proxy and retry."
  },
  'error.sync.rateLimit': {
    zh: 'GitHub API 触发限流，已自动进入冷却期',
    en: 'GitHub API rate limit reached. Sync will resume automatically.'
  },
  'error.sync.auth': {
    zh: 'GitHub 凭证已失效，请重新授权或更新 PAT',
    en: 'GitHub credentials expired. Re-authenticate or update your PAT.'
  },
  'error.sync.permission': {
    zh: '缺少必要的 GitHub 权限（需 repo 权限）',
    en: 'Missing required GitHub scope (repo).'
  },
  'error.sync.server': {
    zh: 'GitHub 服务暂时响应异常，稍后将自动重试',
    en: 'GitHub returned a temporary server error. Retrying automatically.'
  },
  'error.sync.unknown': {
    zh: '同步暂时受阻，请稍后重试',
    en: 'Sync ran into an issue. Please try again shortly.'
  },
  'error.action.rateLimit': {
    zh: 'GitHub 限流中，这次没有执行，恢复后再试',
    en: 'GitHub is rate limiting this account. Nothing was changed; try again once it recovers.'
  },
  'toast.writeStuck': {
    zh: '有修改没有保存到 GitHub，点右上角查看',
    en: 'A change was not saved to GitHub. See the notice at the top right.'
  },
  'error.writeStopped': {
    zh: '多次没有保存成功，已停止重试。可在右上角重试或放弃。',
    en: 'Saving failed several times and has stopped. Retry or discard it at the top right.'
  },
  'error.writeUnconfirmed': {
    zh: '提交结果未确认，稍后自动核对',
    en: 'Submission outcome unconfirmed. Rail checks again shortly.'
  },
  'error.uncertainWrite': {
    zh: '提交结果未确认，请先检查 GitHub',
    en: 'Submission outcome unconfirmed. Please check GitHub first.'
  },

  // M5.4 Views
  'projectIcon.cube': { zh: '立方体', en: 'Cube' },
  'projectIcon.terminal': { zh: '终端', en: 'Terminal' },
  'projectIcon.branch': { zh: '分支', en: 'Branch' },
  'projectIcon.rocket': { zh: '火箭', en: 'Rocket' },
  'projectIcon.layers': { zh: '图层', en: 'Layers' },
  'projectIcon.compass': { zh: '指南针', en: 'Compass' },
  'projectIcon.chip': { zh: '芯片', en: 'Chip' },
  'projectIcon.star': { zh: '星标', en: 'Star' },
  'projectIcon.file': { zh: '文档', en: 'Document' },
  'projectIcon.bolt': { zh: '闪电', en: 'Bolt' },
  'projectIcon.shield': { zh: '盾牌', en: 'Shield' },
  'projectIcon.gear': { zh: '齿轮', en: 'Gear' },
  'overview.changeIcon': { zh: '更换图标与颜色', en: 'Change icon and color' },
  'overview.taskSource': { zh: '任务源', en: 'Task source' },
  'overview.modeGitHub': { zh: 'GitHub 模式', en: 'GitHub mode' },
  'overview.modePrivate': { zh: '私有模式', en: 'Private mode' },
  'overview.hostLabel': { zh: '当前编排宿主', en: 'Orchestrator host' },
  'overview.hostUnmanaged': { zh: '未接管', en: 'Unmanaged' },
  'overview.workerLabel': { zh: '默认 Worker CLI & 模型', en: 'Default Worker CLI & model' },
  'overview.workerUnset': { zh: '未配置 Worker', en: 'No Worker configured' },
  'overview.boardLink': { zh: 'GitHub 看板', en: 'GitHub board' },
  'activity.workDistribution': { zh: '任务分布', en: 'Where the work is' },
  'activity.totalTasks': { zh: '共 {total} 个任务', en: '{total} tasks total' },
  'activity.progressSummary': {
    zh: '已完成 {done} / {total}',
    en: '{done} of {total} done'
  },
  'activity.openTasksForStatus': {
    zh: '查看「{status}」任务',
    en: 'View {status} tasks'
  },
  'activity.noTasks': { zh: '暂无任务', en: 'No tasks yet' },
  'activity.noRecent': { zh: '暂无最近任务动态', en: 'No recent task activity' },
  'activity.localUser': { zh: '本机用户', en: 'Local user' },
  'properties.taskSource': { zh: '任务源', en: 'Task source' },
  'properties.openDir': { zh: '打开目录', en: 'Open folder' },
  'properties.relocateDir': { zh: '重新定位本地目录', en: 'Relocate local folder' },
  'properties.relocateScanning': {
    zh: '正在扫描本机候选目录…',
    en: 'Scanning local candidate folders…'
  },
  'properties.relocateCandidates': {
    zh: '选择扫描到的目录',
    en: 'Choose a detected folder'
  },
  'properties.relocateNoCandidates': {
    zh: '未自动找到匹配目录，可手动选择',
    en: 'No matching folder found automatically; choose one manually'
  },
  'properties.relocateManual': { zh: '手动选择目录…', en: 'Choose folder manually…' },
  'properties.relocateCurrentHint': {
    zh: '当前路径：{path}',
    en: 'Current path: {path}'
  },

  // M5.3 Settings
  'settings.state.installable': { zh: '可安装', en: 'Installable' },
  'settings.state.updatable': { zh: '可更新', en: 'Update available' },
  'settings.state.latest': { zh: '已最新', en: 'Up to date' },
  'settings.state.repair': { zh: '需修复', en: 'Needs repair' },
  'settings.hostRefresh': { zh: '重新检测插件状态', en: 'Recheck plugins' },
  'settings.hostActionInstall': { zh: '安装', en: 'Install' },
  'settings.hostActionUpdate': { zh: '更新', en: 'Update' },
  'settings.hostActionRepair': { zh: '修复', en: 'Repair' },
  'settings.hostCopyPrompt': { zh: '复制配置提示词', en: 'Copy setup prompt' },
  'settings.hostCopied': { zh: '已复制配置提示词', en: 'Setup prompt copied' },
  'settings.hostManualUpdate': {
    zh: '该标准安装目录受写保护，Rail 不会原地覆盖；请手动更新，或复制提示词按指引处理。',
    en: 'This standard installation is write-protected, so Rail will not overwrite it. Update it manually or copy the prompt for guidance.'
  },
  'settings.hostManualRepair': {
    zh: '该异常无法由 Rail 自动修复，请复制配置提示词并按手动指引处理。',
    en: 'Rail cannot repair this state automatically. Copy the setup prompt and follow its manual steps.'
  },
  'settings.hostGrokCopyUnavailable': {
    zh: 'Grok Bot 连接器尚未验证通过，请先安装或修复后再复制配置提示词',
    en: 'Grok Bot connector is not verified. Install or repair it before copying the setup prompt.'
  },
  'settings.hostsEmpty': { zh: '未检测到已安装的宿主', en: 'No installed hosts detected' },
  'settings.hostsLoading': { zh: '正在检测宿主…', en: 'Detecting hosts…' },
  'settings.workerLocalTitle': { zh: '本机 CLI', en: 'Local CLIs' },
  'settings.workerCliTitle': { zh: 'Worker CLI', en: 'Worker CLI' },
  'settings.workerDefaultsTitle': { zh: '全局默认 Worker 模板', en: 'Global default Worker template' },
  'settings.workerDefaultCli': { zh: '默认 CLI', en: 'Default CLI' },
  'settings.workerModel': { zh: '模型', en: 'Model' },
  'settings.workerModelInherit': { zh: '默认模型', en: 'Default model' },
  'settings.workerReasoning': { zh: '推理强度', en: 'Reasoning effort' },
  'settings.workerServiceTier': { zh: '加速档位', en: 'Service tier' },
  'settings.serviceTier.default': { zh: '默认', en: 'Default' },
  'settings.serviceTier.fast': { zh: '快速', en: 'Fast' },
  'settings.serviceTier.ultrafast': { zh: '超快', en: 'Ultrafast' },
  'settings.serviceTier.flex': { zh: '弹性', en: 'Flex' },
  'settings.workerRolesTitle': { zh: '角色覆盖', en: 'Role overrides' },
  'settings.workerRole.research': { zh: '调研', en: 'Research' },
  'settings.workerRole.implementation': { zh: '实现', en: 'Implementation' },
  'settings.workerRole.review': { zh: '审核', en: 'Review' },
  'settings.workerRole.verification': { zh: '验证', en: 'Verification' },
  'settings.workerRoleInherit': { zh: '继承默认', en: 'Inherit default' },
  'settings.workerProfileSave': { zh: '保存模板', en: 'Save template' },
  'settings.workerProfileSaving': { zh: '保存中…', en: 'Saving…' },
  'settings.workerProfileSaved': { zh: '全局默认 Worker 模板已保存', en: 'Global Worker template saved' },
  'settings.workerProfileFailed': { zh: '保存全局默认 Worker 模板失败', en: 'Failed to save global Worker template' },
  'settings.workerProfileLoadFailed': {
    zh: '加载全局默认 Worker 模板失败，已保留现有配置',
    en: 'Failed to load the global Worker template. Existing settings were kept.'
  },
  'settings.workerProfileModelUnavailable': {
    zh: '所选 CLI 的模型列表尚未就绪，请刷新 CLI 检测后再保存',
    en: 'The selected CLI model list is not ready. Refresh CLI detection before saving.'
  },
  'settings.ghBrowserLogin': { zh: '通过浏览器登录 GitHub', en: 'Sign in to GitHub in browser' },
  'settings.ghBrowserWaiting': { zh: '等待在终端完成授权…', en: 'Waiting for terminal authorization…' },
  'settings.ghBrowserCancel': { zh: '取消等待', en: 'Cancel waiting' },
  'settings.ghLoginFailed': { zh: '无法完成 GitHub 浏览器登录', en: 'Could not complete GitHub browser sign-in' },
  'settings.ghLoginSuccess': {
    zh: 'GitHub 授权已完成，账号列表已刷新',
    en: 'GitHub authorization complete; accounts refreshed'
  },
  'settings.ghLoginCanceled': { zh: '已取消 GitHub 浏览器登录', en: 'GitHub browser sign-in cancelled' },
  'settings.ghLoginTimeout': {
    zh: '等待 GitHub 浏览器授权超时，请重试',
    en: 'Timed out waiting for GitHub browser authorization. Try again.'
  },
  'settings.accountEnabled': { zh: '启用账号', en: 'Enable account' },

  // Rail 2.0 workspace → workstream UI
  'common.remove': { zh: '移除', en: 'Remove' },
  'sidebar.workspaces': { zh: '工作区', en: 'Workspaces' },
  'sidebar.newWorkstream': { zh: '新建工作流', en: 'New workstream' },
  'sidebar.newWorkstreamTooltip': { zh: '在此工作区新建工作流', en: 'Create a workstream in this workspace' },
  'sidebar.removeWorkstream': { zh: '从侧栏移除工作流（保留本地数据）', en: 'Remove workstream from sidebar (keeps local data)' },
  'sidebar.renameWorkstream': { zh: '重命名工作流', en: 'Rename workstream' },
  'sidebar.context.openLocalDir': { zh: '打开本地目录', en: 'Open local folder' },
  'sidebar.context.removeWorkspace': { zh: '从列表移除工作区', en: 'Remove workspace from list' },
  'renameDialog.workspaceTitle': { zh: '重命名工作区', en: 'Rename workspace' },
  'renameDialog.workstreamTitle': { zh: '重命名工作流', en: 'Rename workstream' },
  'renameDialog.placeholder': { zh: '输入新名称', en: 'Enter a new name' },
  'renameDialog.required': { zh: '请输入名称', en: 'Enter a name' },
  'workspaceSettings.title': { zh: '工作区设置', en: 'Workspace settings' },
  'workspaceSettings.nameLabel': { zh: '工作区名称', en: 'Workspace name' },
  'workspaceSettings.saveName': { zh: '保存名称', en: 'Save name' },
  'workspaceSettings.nameInvalid': {
    zh: '请输入 1–120 个字符的工作区名称',
    en: 'Enter a workspace name of 1–120 characters'
  },
  'workspaceSettings.iconLabel': { zh: '图标与颜色', en: 'Icon & color' },
  'workspaceSettings.addRemoteRepos': {
    zh: '关联更多远端仓库',
    en: 'Link more remote repositories'
  },
  'workspaceSettings.doneAdding': { zh: '完成', en: 'Done' },
  'workspaceSettings.remoteRepoBadge': { zh: '远端', en: 'Remote' },
  'workspaceSettings.localRepoBadge': { zh: '本地', en: 'Local' },
  'workspaceSettings.reposEmpty': { zh: '还没有关联仓库', en: 'No linked repositories yet' },
  'sidebar.missingDirectory': { zh: '目录失效', en: 'Folder missing' },
  'sidebar.expandWorkspace': { zh: '展开工作区', en: 'Expand workspace' },
  'sidebar.collapseWorkspace': { zh: '收起工作区', en: 'Collapse workspace' },
  'workspace.missingHint': { zh: '可在右侧属性面板中重新定位本地目录，或从列表中移除。', en: 'Relocate the local folder or remove it from the list in the properties panel.' },
  'workspace.noWorkstream': { zh: '此工作区还没有工作流', en: 'This workspace has no workstreams yet' },
  'createProject.mainFolder': { zh: '本地主目录', en: 'Local main folder' },
  'createProject.chooseFolder': { zh: '选择目录', en: 'Choose folder' },
  'createProject.chooseFolderHint': { zh: '选择一个本地目录作为工作区', en: 'Choose a local folder as the workspace' },
  'createProject.reposSection': { zh: '关联仓库', en: 'Linked repositories' },
  'createProject.pureLocalWorkspace': { zh: '纯本地工作区', en: 'Pure local workspace' },
  'createProject.associateMoreRepos': { zh: '关联更多仓库', en: 'Link more repositories' },
  'createProject.associateMoreReposHint': {
    zh: '可选：从已授权的 GitHub 账号勾选远端仓库。',
    en: 'Optional: pick remote repositories from authorized GitHub accounts.'
  },
  'createProject.remoteNoAccounts': {
    zh: '尚未登录 GitHub。请先在设置中登录账号，再勾选远端仓库。',
    en: 'No GitHub account signed in. Sign in from Settings before picking remote repositories.'
  },
  'createProject.remoteOpenSettings': { zh: '打开设置', en: 'Open settings' },
  'createProject.remoteRefresh': { zh: '刷新远端仓库目录', en: 'Refresh repository catalog' },
  'createProject.remoteSearchPlaceholder': {
    zh: '搜索 owner/repo 或账号…',
    en: 'Search owner/repo or account…'
  },
  'createProject.remoteEmpty': { zh: '没有匹配的远端仓库', en: 'No matching remote repositories' },
  'createProject.remoteLoading': { zh: '正在刷新远端仓库…', en: 'Refreshing remote repositories…' },
  'createProject.remoteAlreadyLinked': { zh: '已关联', en: 'Linked' },
  'createProject.remoteLocal': { zh: '本地', en: 'Local' },
  'createProject.remotePrivate': { zh: '私有', en: 'Private' },
  'createProject.remoteSelectedCount': {
    zh: '已选 {count} 个远端仓库',
    en: '{count} remote repositories selected'
  },
  'createProject.selectAllRepos': { zh: '全选子仓库', en: 'Select all repositories' },
  'createProject.existingWorkstreams': { zh: '已有工作流', en: 'Existing workstreams' },
  'createProject.adoptWorkstream': { zh: '一键采用', en: 'Adopt' },
  'createProject.adoptSelectedWorkstreams': { zh: '采用所选工作流（{count}）', en: 'Adopt selected ({count})' },
  'createProject.newWorkstream': { zh: '新建工作流', en: 'New workstream' },
  'createProject.workstreamName': { zh: '工作流名称', en: 'Workstream name' },
  'createProject.workstreamNamePlaceholder': { zh: '默认使用文件夹名称', en: 'Defaults to the folder name' },
  'createProject.workstreamDesc': { zh: '描述（可选）', en: 'Description (optional)' },
  'createProject.workstreamDescPlaceholder': { zh: '简短描述这个工作流的目标', en: 'Briefly describe this workstream' },
  'createProject.duplicateWorkstream': { zh: '此工作区已存在同名工作流「{name}」', en: 'A workstream named "{name}" already exists in this workspace' },
  'createProject.nameInvalid': { zh: '请输入 1–120 个字符的工作流名称', en: 'Enter a workstream name of 1–120 characters' },
  'createProject.createAndEnter': { zh: '创建并进入', en: 'Create and open' },
  'iconPicker.searchPlaceholder': { zh: '搜索中文或英文图标…', en: 'Search icons in Chinese or English…' },
  'iconPicker.noResults': { zh: '没有匹配的图标', en: 'No matching icons' },
  'iconPicker.colors': { zh: '颜色', en: 'Color' },
  'iconPicker.chooseWorkspaceIcon': { zh: '选择工作区图标与颜色', en: 'Choose workspace icon and color' },
  'iconPicker.chooseWorkstreamIcon': { zh: '选择工作流图标与颜色', en: 'Choose workstream icon and color' },
  'iconPicker.defaultBackgroundHint': { zh: '未选颜色时使用图标默认背景', en: 'Uses the icon default background until a color is chosen' },
  'overview.workspaceLabel': { zh: '所属工作区', en: 'Workspace' },
  'overview.reposLabel': { zh: '关联仓库列表', en: 'Linked repositories' },
  'overview.pureLocal': { zh: '纯本地', en: 'Pure local' },
  'properties.workspace': { zh: '所属工作区', en: 'Workspace' },
  'properties.owner': { zh: '负责人', en: 'Owner' },
  'properties.repos': { zh: '关联仓库', en: 'Linked repositories' },
  'properties.addLocalRepo': { zh: '添加本地仓库', en: 'Add local repository' },
  'properties.linkRemoteRepo': { zh: '关联远端仓库', en: 'Link remote repository' },
  'properties.addRepo': { zh: '关联', en: 'Link' },
  'properties.removeRepo': { zh: '移除仓库', en: 'Remove repository' },
  'properties.removeFromList': { zh: '从列表移除', en: 'Remove from list' },
  'properties.taskIssues': { zh: '任务关联 Issue', en: 'Task GitHub Issues' },
  'properties.taskIssueTask': { zh: '本地任务', en: 'Local task' },
  'properties.taskIssueTaskPlaceholder': { zh: '选择任务', en: 'Select a task' },
  'properties.taskIssueRefPlaceholder': {
    zh: 'Issue 链接、owner/repo#12 或 #12',
    en: 'Issue URL, owner/repo#12, or #12'
  },
  'properties.taskIssueLookup': { zh: '查询', en: 'Look up' },
  'properties.taskIssueLink': { zh: '关联', en: 'Link' },
  'properties.taskIssueUnlink': { zh: '解除关联', en: 'Unlink' },
  'properties.taskIssueEmpty': { zh: '当前工作流还没有本地任务', en: 'This workstream has no local tasks yet' },
  'properties.taskIssueLinked': { zh: '已关联 #{number}', en: 'Linked #{number}' },
  'properties.taskIssueLookupResult': { zh: '{title}（{state}）', en: '{title} ({state})' },
  'properties.taskIssueStateOpen': { zh: '打开', en: 'Open' },
  'properties.taskIssueStateClosed': { zh: '已关闭', en: 'Closed' },
  'prs.globalTitle': { zh: '全局 PR', en: 'All pull requests' },
  'prs.noReposTitle': { zh: '未关联 GitHub 仓库', en: 'No GitHub repositories linked' },
  'prs.noReposDesc': { zh: '当前工作区未关联 GitHub 仓库，在右侧属性面板关联仓库后可聚合 PR。', en: 'This workspace has no linked GitHub repositories. Link one in the properties panel to aggregate pull requests.' },
  'header.projectViews': { zh: '工作流视图', en: 'Workstream views' },
  'cmd.searchPlaceholder': { zh: '搜索工作区、工作流、视图或命令…', en: 'Search workspaces, workstreams, views, or commands…' },
  'cmd.viewsGroup': { zh: '当前视图', en: 'Views' },
  'cmd.workspacesGroup': { zh: '工作区', en: 'Workspaces' },
  'cmd.workstreamsGroup': { zh: '工作流', en: 'Workstreams' },
  'cmd.newWorkspace': { zh: '新建工作区', en: 'New workspace' },
  'cmd.newWorkstream': { zh: '新建工作流', en: 'New workstream' },

  // M7.3 local overview, milestones, progress and activity
  'overview.onlyLocal': { zh: '仅本地', en: 'Local only' },
  'properties.workflowStatus': { zh: '工作流状态', en: 'Workflow status' },
  'properties.workflowActive': { zh: '进行中', en: 'Active' },
  'properties.workflowInactive': { zh: '未激活', en: 'Inactive' },
  'properties.workflowArchived': { zh: '已归档', en: 'Archived' },
  'properties.updatedAt': { zh: '更新日期', en: 'Updated' },
  'properties.localMode': { zh: '本地模式', en: 'Local mode' },
  'properties.noTaskData': { zh: '暂无任务数据', en: 'No task data yet' },
  'milestones.create': { zh: '新建里程碑', en: 'New milestone' },
  'milestones.createTitle': { zh: '新建里程碑', en: 'New milestone' },
  'milestones.titlePlaceholder': { zh: '里程碑名称...', en: 'Milestone name...' },
  'milestones.notesPlaceholder': { zh: '说明（可选）...', en: 'Notes (optional)...' },
  'milestones.targetDate': { zh: '目标日期（可选）', en: 'Target date (optional)' },
  'milestones.createEmptyError': { zh: '请输入里程碑名称', en: 'Enter a milestone name' },
  'milestones.expand': { zh: '展开子任务', en: 'Show sub-tasks' },
  'milestones.collapse': { zh: '收起子任务', en: 'Hide sub-tasks' },
  'milestones.noChildren': { zh: '暂无子任务', en: 'No sub-tasks yet' },
  'milestones.addChildPlaceholder': { zh: '输入子任务标题，回车创建...', en: 'Sub-task title, press Enter...' },
  'milestones.add': { zh: '添加', en: 'Add' },
  'milestones.attachExisting': { zh: '关联已有任务', en: 'Link existing task' },
  'milestones.attachEmpty': { zh: '没有可关联的未归属任务', en: 'No unassigned tasks to link' },
  'milestones.attachSearchPlaceholder': { zh: '搜索未归属任务…', en: 'Search unassigned tasks…' },
  'milestones.attachNoMatch': { zh: '没有匹配的任务', en: 'No matching tasks' },
  'milestones.unbind': { zh: '解绑', en: 'Unlink' },
  'milestones.saveError': { zh: '操作失败：{message}', en: 'Action failed: {message}' },
  'taskDrawer.title': { zh: '任务详情', en: 'Task details' },
  'taskDrawer.titleLabel': { zh: '标题', en: 'Title' },
  'taskDrawer.notes': { zh: '说明', en: 'Notes' },
  'taskDrawer.notesPlaceholder': { zh: '添加任务说明...', en: 'Add task notes...' },
  'taskDrawer.milestone': { zh: '所属里程碑', en: 'Milestone' },
  'taskDrawer.noMilestone': { zh: '不归属里程碑', en: 'No milestone' },
  'taskDrawer.markMilestone': { zh: '作为里程碑', en: 'Mark as milestone' },
  'taskDrawer.milestoneHasChildrenHint': { zh: '有子任务的任务是隐式里程碑，不能取消标记或移动归属。', en: 'Tasks with sub-tasks are implicit milestones and cannot be unmarked or moved under another milestone.' },
  'taskDrawer.targetDate': { zh: '目标日期', en: 'Target date' },
  'taskDrawer.createdAt': { zh: '创建时间', en: 'Created' },
  'taskDrawer.updatedAt': { zh: '更新时间', en: 'Updated' },
  'taskDrawer.viewInTasks': { zh: '在任务列表中查看', en: 'Open in Tasks' },
  'taskDrawer.statusBacklog': { zh: '待规划', en: 'Backlog' },
  'taskDrawer.statusTodo': { zh: '待办', en: 'Todo' },
  'taskDrawer.statusInProgress': { zh: '进行中', en: 'In Progress' },
  'taskDrawer.statusInReview': { zh: '待审核', en: 'In Review' },
  'taskDrawer.statusStaging': { zh: '暂存', en: 'Staging' },
  'taskDrawer.statusDone': { zh: '已完成', en: 'Done' },
  'taskDrawer.statusCanceled': { zh: '已取消', en: 'Canceled' },
  'taskDrawer.priorityUrgent': { zh: '紧急', en: 'Urgent' },
  'taskDrawer.priorityHigh': { zh: '高', en: 'High' },
  'taskDrawer.priorityMedium': { zh: '中', en: 'Medium' },
  'taskDrawer.priorityLow': { zh: '低', en: 'Low' },
  'taskDrawer.parentErrorSelf': { zh: '任务不能作为自己的父级。', en: 'A task cannot be its own parent.' },
  'taskDrawer.parentErrorCycle': { zh: '该归属会形成循环依赖。', en: 'Parent assignment would create a cycle.' },
  'taskDrawer.parentErrorMissing': { zh: '找不到父级任务。', en: 'Parent task not found.' },
  'taskDrawer.parentErrorNested': { zh: '里程碑不能嵌套在其他任务下。', en: 'Milestones cannot be nested.' },
  'taskDrawer.parentErrorChildren': { zh: '已有子任务的任务不能归属到其他父级。', en: 'A task with child tasks cannot belong to another parent.' },
  'activity.taskCreated': { zh: '创建了任务', en: 'Created task' },
  'activity.taskUpdated': { zh: '更新了任务', en: 'Updated task' },
  'activity.taskCompleted': { zh: '完成了任务', en: 'Completed task' },
  'activity.taskCanceled': { zh: '取消了任务', en: 'Canceled task' },
  'activity.ledgerUpdate': { zh: '记录了进展', en: 'Progress note' },
  'activity.threadPost': { zh: '发布了动态', en: 'Posted update' },

} as const

export type MessageKey = keyof typeof MESSAGES
