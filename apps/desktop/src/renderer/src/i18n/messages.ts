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
  'app.loadingProjects': { zh: '正在加载 GitHub 项目...', en: 'Loading GitHub Projects...' },
  'app.emptyProjectsHint': {
    zh: '你可以在左侧选择已有项目，或点击「新建」同步创建 GitHub 项目',
    en: 'Select an existing project on the left, or click "New" to create a GitHub Project'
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
  'sidebar.projects': { zh: '项目', en: 'Projects' },
  'sidebar.newProject': { zh: '新建', en: 'New' },
  'sidebar.newProjectTooltip': {
    zh: '新建私有或 GitHub 项目',
    en: 'Create a private or GitHub project'
  },
  'sidebar.noEnabledAccountHint': {
    zh: '未检测到启用账号，请在左下角设置中检查 gh 登录或添加 PAT。',
    en: 'No active account found. Check gh CLI login or add a PAT in Settings.'
  },
  'sidebar.noActiveProjects': { zh: '暂无本地绑定的看板', en: 'No locally linked boards' },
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
  'properties.autoSync': { zh: '自动同步', en: 'Auto-sync' },
  'properties.autoSyncChecking': { zh: '检查中...', en: 'Checking...' },
  'properties.autoSyncReady': { zh: '已开启', en: 'Active' },
  'properties.autoSyncNeedsUpdate': { zh: '需更新', en: 'Update' },
  'properties.autoSyncEnable': { zh: '一键开启', en: 'Enable' },
  'properties.autoSyncEnabling': { zh: '配置中...', en: 'Setting up...' },
  'properties.autoSyncRefreshTooltip': {
    zh: '刷新 PROJECT_TOKEN 与自动同步 Workflow',
    en: 'Refresh PROJECT_TOKEN & sync workflow'
  },
  'properties.autoSyncCustomPat': { zh: '自定义 PAT', en: 'Custom PAT' },
  'properties.autoSyncPatPlaceholder': {
    zh: '可选：填入独立 PAT（留空则复用当前账号 Token）',
    en: 'Optional: dedicated PAT (blank reuses account token)'
  },
  'properties.autoSyncCreatePatLink': { zh: '去 GitHub 生成', en: 'Create on GitHub' },
  'properties.autoSyncApply': { zh: '写入并开启', en: 'Apply' },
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
  'overview.autoSyncActive': { zh: '自动同步已开启', en: 'Auto-sync active' },
  'overview.autoSyncEnable': { zh: '一键开启自动同步', en: 'Enable auto-sync' },
  'overview.autoSyncUpdate': { zh: '更新自动同步', en: 'Update auto-sync' },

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
  'workspace.noPrivate': { zh: '暂无私有项目', en: 'No private projects' },
  'workspace.missing': { zh: '{name} 路径失效', en: 'Missing path for {name}' },
  'workspace.confirm': { zh: '确认使用 {path}', en: 'Use {path}' },
  'workspace.chooseAccount': {
    zh: '请选择访问 {owner} 看板的 GitHub 账号',
    en: 'Choose a GitHub account to access projects owned by {owner}'
  },
  'workspace.hostRefreshFailed': {
    zh: '无法读取已绑定的 GitHub 看板，请检查所有者、看板编号和账号权限。',
    en: 'Cannot read the linked GitHub project. Check the owner, project number and account permissions.'
  },
  'workspace.rebindRequired': {
    zh: '无法确认原项目绑定。请通过「新建」选择此目录并重新关联看板。',
    en: 'Cannot confirm the previous binding. Use New to select this folder and link the board again.'
  },
  'workspace.repairError': { zh: '目录不可用或仓库不匹配，请重新选择。', en: 'Folder unavailable or repository mismatch. Choose again.' },
  'createProject.title': { zh: '新建项目', en: 'New project' },
  'createProject.github': { zh: 'GitHub', en: 'GitHub' },
  'createProject.private': { zh: '私有', en: 'Private' },
  'createProject.main': { zh: '本地 main 目录（必选）', en: 'Local main folder (required)' },
  'createProject.choose': { zh: '选择目录', en: 'Choose folder' },
  'createProject.invalid': { zh: '请选择 main 分支的主目录，勿选子目录或关联工作树。', en: 'Choose the primary checkout on main. Subfolders and linked worktrees are unavailable.' },
  'createProject.noOrigin': { zh: '未找到 GitHub origin，请选择已关联仓库的主目录。', en: 'No GitHub origin. Choose a linked checkout.' },
  'createProject.scanError': { zh: '无法读取仓库或看板，请检查账号权限或重选目录。', en: 'Cannot load repository or boards. Check access or choose the folder again.' },
  'createProject.unreadable': {
    zh: '无法读取 .workstream/state.json，请先修复文件再接入。',
    en: 'Cannot read .workstream/state.json. Repair the file before connecting.'
  },
  'createProject.chooseBoard': { zh: '请选择看板或新建', en: 'Choose a board or create one' },
  'createProject.missingBoard': {
    zh: '未找到原绑定看板。请检查账号和仓库，或明确选择其他看板或新建看板以替换原绑定。',
    en: 'The linked board was not found. Check the account and repository, or choose another board or create one to replace the link.'
  },
  'createProject.existingWorkspace': {
    zh: '已检测到现有 Workstream，确认后直接接入。', en: 'Existing Workstream detected. Confirm to connect this workspace.'
  },
  'createProject.creationDenied': {
    zh: '当前账号无法为此仓库的所有者创建看板，请选择已有看板或更换账号。',
    en: 'This account cannot create a project for the repository owner. Select an existing project or switch accounts.'
  },
  'createProject.linkFailed': {
    zh: '看板已创建，但未能确认仓库关联。未保存本地绑定，请先在 GitHub 检查关联状态。',
    en: 'Project created, but repository linking was not confirmed. No local binding was saved. Check the link on GitHub.'
  },
  'createProject.privateError': { zh: '无法创建私有项目，请检查目录权限及当前 Workstream 任务源。', en: 'Check folder permissions and the active Workstream task source.' },
  'createProject.scanning': { zh: '正在查找关联看板…', en: 'Looking for linked boards…' },
  'createProject.board': { zh: 'GitHub Projects v2 看板', en: 'GitHub Projects v2 board' },
  'createProject.defaultBoard': { zh: '新建默认看板', en: 'Create a default board' },
  'createProject.bind': { zh: '关联看板', en: 'Link board' },
  'createProject.partial': { zh: '已保存本地绑定。请在 GitHub 检查看板字段与仓库关联，并在项目属性中检查同步工作流。', en: 'Local binding saved. Check the board fields and repository link on GitHub and the workflow in project properties.' },
  'createProject.account': { zh: '归属 GitHub 账号', en: 'GitHub account' },
  'createProject.name': { zh: '项目名称', en: 'Project name' },
  'createProject.namePlaceholder': {
    zh: '例如：Agent Flow 或 Core Roadmap',
    en: 'e.g., Agent Flow or Core Roadmap'
  },
  'createProject.shortDesc': { zh: '简短说明（可选）', en: 'Short description (optional)' },
  'createProject.shortDescPlaceholder': {
    zh: '一句话介绍项目目标...',
    en: 'One-line project goal...'
  },
  'createProject.cloneTemplate': {
    zh: '从账号模板克隆',
    en: 'Clone account template'
  },
  'createProject.cloneTemplateYes': {
    zh: '将完整继承模板的 Backlog / Todo / In Progress / In Review / Staging / Done / Canceled 状态列与字段。',
    en: 'Inherits Backlog / Todo / In Progress / In Review / Staging / Done / Canceled columns and fields.'
  },
  'createProject.cloneTemplateNo': {
    zh: '当前账号尚未在设置中指定模板项目，将先使用标准模式创建。',
    en: 'No template project configured for this account yet; creates via standard createProjectV2.'
  },
  'createProject.defaultRepo': {
    zh: '默认承载任务的仓库（GitHub 任务需归属到仓库下）',
    en: 'Default repository for issues (GitHub issues belong to a repo)'
  },
  'createProject.repository': { zh: 'GitHub 仓库', en: 'GitHub repository' },
  'createProject.newRepoName': { zh: '新私有仓库名称', en: 'New private repository name' },
  'createProject.keepRemote': { zh: '仅绑定任务仓库，不更改本地 Git 远程地址或推送代码。', en: 'Links the issue repository without changing Git remotes or pushing code.' },
  'createProject.repoExisting': { zh: '绑定已有仓库', en: 'Existing repo' },
  'createProject.repoCreatePrivate': { zh: '自动建私有库', en: 'Create private repo' },
  'createProject.repoNone': { zh: '暂不绑定', en: 'None for now' },
  'createProject.privateRepoPlaceholder': {
    zh: '私有仓库名（留空则按项目名自动生成）',
    en: 'Private repo name (leave blank to auto-generate)'
  },
  'createProject.autoSyncWorkflow': {
    zh: '自动配置 GitHub Actions 看板同步',
    en: 'Auto-setup GitHub Actions board sync'
  },
  'createProject.autoSyncWorkflowDesc': {
    zh: '自动向仓库写入 rail-project-sync.yml、项目变量与 PROJECT_TOKEN（复用当前账号 Token，无需网页手配）。',
    en: 'Installs rail-project-sync.yml, variables, and PROJECT_TOKEN using your account token — zero web setup.'
  },
  'createProject.submitting': { zh: '正在创建并同步...', en: 'Creating & syncing...' },
  'createProject.submit': { zh: '创建项目', en: 'Create Project' },

  // Settings Modal
  'settings.title': { zh: '偏好设置', en: 'Settings' },
  'settings.closeTitle': { zh: '关闭设置', en: 'Close settings' },
  'settings.tabHosts': { zh: '宿主插件', en: 'Host plugins' },
  'settings.short.hosts': { zh: '插件', en: 'Plugins' },
  'settings.short.dispatch': { zh: '派发', en: 'Workers' },
  'settings.short.accounts': { zh: '账号', en: 'GitHub' },
  'settings.short.repos': { zh: '仓库', en: 'Repos' },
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
  'settings.hostState.synced': { zh: '已就绪', en: 'Ready' },
  'settings.hostState.outdated': { zh: '待更新', en: 'Outdated' },
  'settings.hostState.not_installed': { zh: '未安装', en: 'Not installed' },
  'settings.hostState.broken': { zh: '异常', en: 'Needs attention' },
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
  'settings.claudeHint': { zh: '通过 Claude Code 本地插件市场同步。新开会话后生效。', en: 'Sync via the local Claude Code marketplace. Start a new session to apply.' },
  'settings.desktopDispatch': { zh: '桌面终端派发（含其他 CLI）', en: 'Desktop terminal dispatch (includes other CLIs)' },
  'settings.workerConfirm': { zh: '安装 {agent}', en: 'Install {agent}' },
  'settings.workerInstalling': { zh: '正在安装，请稍后重新检测', en: 'Installing. Refresh shortly.' },
  'settings.workerInstallFailed': { zh: '安装失败', en: 'Installation failed' },
  'settings.grokHint': {
    zh: '在 Grok Bot 的 Connect apps 中添加自定义连接器。配置只含本机启动参数，不含密钥。',
    en: 'Add a custom connector in Grok Bot under Connect apps. The configuration contains local launch settings only, with no secrets.'
  },
  'settings.grokJson': { zh: '复制连接器 JSON', en: 'Copy connector JSON' },
  'settings.grokPrompt': { zh: '复制配置提示词', en: 'Copy setup prompt' },
  'settings.copyFailed': { zh: '未能写入剪贴板，请重试', en: 'Clipboard unavailable. Try again.' },
  'settings.workerCount': { zh: 'Worker CLI · {count} 可用', en: 'Worker CLIs · {count} ready' },
  'settings.workerInstall': { zh: '安装选项', en: 'Install options' },
  'settings.workerFailed': { zh: 'Worker CLI 操作失败，请重试', en: 'Worker CLI action failed. Try again.' },
  'settings.accountCount': { zh: 'GitHub · {count} 个账号与配额', en: 'GitHub · {count} accounts & quota' },
  'settings.usageEmpty': { zh: '暂无用量，请检查账号是否启用。', en: 'No usage data. Check for enabled accounts.' },
  'settings.usageUnknown': { zh: '暂时无法获取配额', en: 'Quota unavailable' },
  'settings.tabAppearance': { zh: '外观与同步', en: 'Appearance & Sync' },
  'settings.tabAccounts': { zh: 'GitHub 账号与配额', en: 'GitHub & quota' },
  'settings.tabRepos': { zh: '默认仓库', en: 'Default Repos' },
  'settings.appearanceTitle': { zh: '外观与同步', en: 'Appearance & Sync' },
  'settings.appearanceDesc': {
    zh: '调整界面主题、语言、文字行距与后台同步频率。',
    en: 'Configure theme, language, density, and background sync interval.'
  },
  'settings.themeTitle': { zh: '主题模式', en: 'Theme' },
  'settings.themeDesc': {
    zh: '默认跟随 macOS 系统深浅外观',
    en: 'Follows macOS appearance by default'
  },
  'settings.themeSystem': { zh: '跟随系统', en: 'System' },
  'settings.themeLight': { zh: '浅色', en: 'Light' },
  'settings.themeDark': { zh: '深色', en: 'Dark' },
  'settings.langTitle': { zh: '界面语言', en: 'Language' },
  'settings.langDesc': {
    zh: '支持跟随系统或手动切换中文 / English',
    en: 'Follow system locale or switch between 中文 / English'
  },
  'settings.langSystem': { zh: '跟随系统', en: 'System' },
  'settings.densityTitle': { zh: '字体与行密度', en: 'Font & Density' },
  'settings.densityDesc': {
    zh: '支持随时使用 ⌘- / ⌘+ 快速调整',
    en: 'Also adjustable anytime with ⌘- / ⌘+'
  },
  'settings.densitySm': { zh: '紧凑 小', en: 'Compact' },
  'settings.densityMd': { zh: '标准 中', en: 'Default' },
  'settings.densityLg': { zh: '舒适 大', en: 'Relaxed' },
  'settings.ghShimTitle': {
    zh: '自动追踪 Agent 来源 (gh 透明打标)',
    en: 'Auto Agent Attribution (gh shim)'
  },
  'settings.ghShimDesc': {
    zh: '在 ~/.rail/bin/gh 注入轻量包装层，识别本地编码 Agent 并自动补全来源标记（人类终端调用零改动）。',
    en: 'Installs a transparent ~/.rail/bin/gh wrapper that auto-tags local coding agents without touching human CLI calls.'
  },
  'settings.ghShimHint': {
    zh: '已接入：{path}（新开的 Agent 会话会自动生效）',
    en: 'Shim path: {path} (new agent sessions pick it up automatically)'
  },
  'settings.ghShimActive': { zh: '已启用', en: 'Enabled' },
  'settings.ghShimEnable': { zh: '一键启用', en: 'Enable' },
  'settings.ghShimUpdate': { zh: '修复 / 更新', en: 'Repair / Update' },
  'settings.ghShimDisable': { zh: '停用', en: 'Disable' },
  'settings.ghShimNoGh': { zh: '未检测到 gh CLI', en: 'gh CLI not found' },
  'settings.accountsTitle': { zh: 'GitHub 账号与看板模板', en: 'GitHub Accounts & Templates' },
  'settings.accountsDesc': {
    zh: '管理已接入的 GitHub 账号，并指定新建项目时沿用的看板列模板。',
    en: 'Manage connected GitHub accounts and choose templates for new projects.'
  },
  'settings.removePatTooltip': { zh: '移除 PAT 账号', en: 'Remove PAT account' },
  'settings.rateLimited': {
    zh: 'GitHub 限流中，同步已暂停，预计 {time} 自动恢复',
    en: 'GitHub rate limit reached. Sync is paused and resumes around {time}.'
  },
  'settings.syncErrorPrefix': { zh: '同步报错：{msg}', en: 'Sync error: {msg}' },
  'settings.templateLabel': { zh: '新建项目复用模板', en: 'Project template' },
  'settings.defaultColumns': {
    zh: '默认标准列（不复制模板）',
    en: 'Default columns (no template copy)'
  },
  'settings.patPlaceholder': {
    zh: '添加 GitHub PAT Token（需 repo + project 权限）...',
    en: 'Add GitHub PAT Token (requires repo + project scopes)...'
  },
  'settings.usageTitle': { zh: 'GitHub API 用量', en: 'GitHub API usage' },
  'settings.usageDesc': {
    zh: '每小时额度由 Rail、Agent 和自动更新共用，蓝色是 Rail 用掉的部分。',
    en: 'Rail, agents and the sync workflow share one hourly quota. Blue is Rail’s part.'
  },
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
  'settings.reposTitle': { zh: '默认任务仓库', en: 'Default Issue Repositories' },
  'settings.reposDesc': {
    zh: '为每个项目指定新建任务时默认写入的 GitHub 仓库。',
    en: 'Choose the default GitHub repository when creating issues per project.'
  },
  'settings.unboundRepo': { zh: '未绑定默认仓库', en: 'No default repository' },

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
  'toast.railSkillSynced': {
    zh: '已同步 rail-kanban 技能至本机 Agent 目录',
    en: 'Synced rail-kanban skill to local Agent directories'
  },
  'toast.railSkillUninstalled': {
    zh: '已卸载 Rail 托管的 rail-kanban 技能链接',
    en: 'Removed Rail-managed rail-kanban skill links'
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
    zh: 'GitHub 额度剩余不多，只更新了项目列表',
    en: 'The GitHub quota is running low, so only the project list was updated'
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
    zh: '将在 {terminal} 中打开独立终端执行官方安装命令，并自动同步内置 rail-kanban 技能。此操作仅安装 CLI，不会创建 Worktree 或派发当前任务。',
    en: 'Opens a separate tab in {terminal} to run the official installer and automatically syncs the built-in rail-kanban skill. This will not create a worktree or dispatch this issue.'
  },
  'dispatch.installCommandLabel': { zh: '官方安装命令', en: 'Official install command' },
  'dispatch.installCopyCmd': { zh: '复制命令', en: 'Copy' },
  'dispatch.installCopiedCmd': { zh: '已复制', en: 'Copied' },
  'dispatch.installDocsLink': { zh: '查看官方文档', en: 'Official docs' },
  'dispatch.installConfirmBtn': { zh: '在 {terminal} 中安装', en: 'Install in {terminal}' },
  'dispatch.terminalLabel': { zh: '目标终端', en: 'Target terminal' },
  'dispatch.notInstalled': { zh: '未安装', en: 'Not found' },
  'dispatch.promptLabel': { zh: 'rail-kanban 初始提示词', en: 'rail-kanban Prompt' },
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
  'settings.tabDispatch': { zh: 'Worker CLI 与派发', en: 'Worker CLIs' },
  'settings.reposLocalLabel': { zh: '本地克隆目录', en: 'Local clone' },
  'settings.reposLocalUnbound': { zh: '未绑定', en: 'Not bound' },
  'settings.reposBindBtn': { zh: '绑定目录', en: 'Bind' },
  'settings.dispatchTitle': { zh: 'Worker CLI 与隔离工作区', en: 'Worker CLIs & Worktrees' },
  'settings.dispatchDesc': {
    zh: '管理 Workstream 支持的 CLI。桌面终端派发可单独选择其他工具。',
    en: 'Manage supported Workstream CLIs. Desktop terminal dispatch also supports other tools.'
  },
  'settings.defaultAgentTitle': { zh: '默认 Coding Agent CLI', en: 'Default Coding Agent CLI' },
  'settings.defaultAgentDesc': {
    zh: '一键派发时默认选中的本机终端 Agent',
    en: 'Pre-selected CLI when dispatching an issue'
  },
  'settings.defaultTerminalTitle': { zh: '默认终端应用', en: 'Default Terminal App' },
  'settings.defaultTerminalDesc': {
    zh: '支持 Ghostty、iTerm2、Warp 与 macOS Terminal',
    en: 'Supports Ghostty, iTerm2, Warp, and macOS Terminal'
  },
  'settings.autoCleanupTitle': {
    zh: '自动清理已完结 Worktree',
    en: 'Auto-clean completed worktrees'
  },
  'settings.autoCleanupDesc': {
    zh: 'Rail 合并 PR 并确认它关闭了 Issue 后，仅清理已合入默认分支、干净且空闲的 Worktree。',
    en: 'After Rail confirms that a PR merge closed its issue, remove the worktree only if it is integrated into the default branch, clean, and idle.'
  },
  'settings.cleanupCompletedBtn': {
    zh: '清理已完结 ({count})',
    en: 'Clean completed ({count})'
  },
  'settings.worktreeCompletedBadge': { zh: '已完结', en: 'Completed' },
  'settings.railSkillTitle': {
    zh: 'rail-kanban Agent 技能',
    en: 'Built-in rail-kanban Skill'
  },
  'settings.railSkillDesc': {
    zh: '自动同步内置 rail-kanban 技能到 ~/.agents/skills 及已安装 Agent CLI 的技能目录，让派发的 Agent 按看板流程建分支、更新徽章并提 PR。',
    en: 'Syncs the bundled rail-kanban skill to ~/.agents/skills and detected Agent CLI skill directories so dispatched agents follow your board workflow.'
  },
  'settings.railSkillTargetsHint': {
    zh: '已连接 {linked}/{total} 个目录：{targets}',
    en: 'Linked {linked}/{total} directories: {targets}'
  },
  'settings.railSkillSyncBtn': { zh: '一键同步', en: 'Sync skill' },
  'settings.railSkillUpdateBtn': { zh: '更新同步', en: 'Update sync' },
  'settings.railSkillSyncedBadge': { zh: '已同步', en: 'Synced' },
  'settings.railSkillUninstallBtn': { zh: '卸载', en: 'Uninstall' },
  'settings.railSkillWorking': { zh: '同步中...', en: 'Syncing...' },
  'settings.autoDetectOption': { zh: '自动选择已安装', en: 'Auto-detect installed' },
  'settings.worktreesSectionTitle': {
    zh: '活跃隔离 Worktree（~/.rail/worktrees）',
    en: 'Active Isolated Worktrees (~/.rail/worktrees)'
  },
  'settings.worktreesEmpty': {
    zh: '当前没有派发创建的隔离 Worktree。在任意任务上右键或点击「派发」即可自动创建。',
    en: 'No active worktrees yet. Right-click any issue or click Dispatch to create one.'
  },
  'settings.worktreeRefresh': { zh: '刷新状态', en: 'Refresh status' },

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
  'error.wfCheck.network': {
    zh: '暂无法连接 GitHub 检测自动同步，请检查网络后重试',
    en: "Couldn't reach GitHub to check auto-sync. Check your connection and retry."
  },
  'error.wfCheck.rateLimit': {
    zh: 'GitHub API 请求频率受限，稍后可重试',
    en: 'GitHub API rate limit reached. Try again shortly.'
  },
  'error.wfCheck.auth': {
    zh: 'GitHub 登录凭证已失效，请重新授权后重试',
    en: 'GitHub authentication expired. Re-authenticate and try again.'
  },
  'error.wfCheck.permission': {
    zh: '当前账号缺少仓库 Actions 访问权限',
    en: 'Missing GitHub Actions access permission for this repository.'
  },
  'error.wfCheck.notFound': {
    zh: '未找到目标仓库或当前账号无访问权限',
    en: 'Repository not found or inaccessible with this account.'
  },
  'error.wfCheck.server': {
    zh: 'GitHub 服务暂时响应异常，请稍后重试',
    en: 'GitHub is temporarily unavailable. Please try again shortly.'
  },
  'error.wfCheck.unknown': {
    zh: '暂无法获取自动同步状态，请稍后重试',
    en: "Couldn't check auto-sync status. Please try again."
  },

  'error.wfSetup.network': {
    zh: '网络连接中断导致配置未完成，请重试',
    en: 'Setup interrupted by a network issue. Please retry.'
  },
  'error.wfSetup.workflowScope': {
    zh: '当前凭证缺少 workflow 权限，请填入含 workflow 权限的 PAT，或执行 gh auth refresh -s repo,project,workflow',
    en: 'Token lacks the workflow scope. Use a PAT with repo, project, workflow scopes or run: gh auth refresh -s repo,project,workflow.'
  },
  'error.wfSetup.ghCli': {
    zh: '写入仓库 Secret 失败，请确认本机 gh CLI 已正常登录',
    en: "Couldn't save repository secret. Ensure gh CLI is signed in."
  },
  'error.wfSetup.auth': {
    zh: 'GitHub 登录凭证已失效，请重新授权后再开启',
    en: 'GitHub authentication expired. Re-authenticate and try again.'
  },
  'error.wfSetup.rateLimit': {
    zh: 'GitHub API 请求频率受限，请稍后重试',
    en: 'GitHub API rate limit reached. Please try again shortly.'
  },
  'error.wfSetup.permission': {
    zh: '当前账号缺少修改该仓库 Actions 配置的权限',
    en: 'Insufficient permission to configure Actions on this repository.'
  },
  'error.wfSetup.server': {
    zh: 'GitHub 服务暂时响应异常，请稍后重试',
    en: 'GitHub is temporarily unavailable. Please try again shortly.'
  },
  'error.wfSetup.unknown': {
    zh: '自动同步配置未完成，请稍后重试',
    en: "Auto-sync setup couldn't be completed. Please try again."
  },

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
    zh: '缺少必要的 GitHub 权限（需 repo 与 project 权限）',
    en: 'Missing required GitHub scopes (repo and project).'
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
  'stuckWrites.pill': { zh: '{count} 项未保存', en: '{count} not saved' },
  'stuckWrites.pillCompact': { zh: '{count}', en: '{count}' },
  'stuckWrites.title': { zh: '有修改没有保存到 GitHub', en: 'Some changes were not saved to GitHub' },
  'stuckWrites.uncertain': {
    zh: '不确定 GitHub 是否已收到。稍后会自动核对，也可以先去 GitHub 看一眼。',
    en: 'GitHub may or may not have received it. Rail checks again shortly, or look on GitHub first.'
  },
  'stuckWrites.retry': { zh: '重试', en: 'Try again' },
  'stuckWrites.sendAgain': { zh: '重新提交', en: 'Send again' },
  'stuckWrites.discard': { zh: '放弃这次修改', en: 'Discard change' },
  'stuckWrites.kind.update_status': { zh: '状态', en: 'Status' },
  'stuckWrites.kind.update_priority': { zh: '优先级', en: 'Priority' },
  'stuckWrites.kind.update_assignees': { zh: '负责人', en: 'Assignees' },
  'stuckWrites.kind.update_issue_content': { zh: '标题或正文', en: 'Title or description' },
  'stuckWrites.kind.create_issue': { zh: '新任务', en: 'New issue' },
  'stuckWrites.kind.add_comment': { zh: '评论', en: 'Comment' },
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
  'overview.changeIcon': { zh: '更换项目图标', en: 'Change project icon' },
  'overview.taskSource': { zh: '任务源', en: 'Task source' },
  'overview.modeGitHub': { zh: 'GitHub 模式', en: 'GitHub mode' },
  'overview.modePrivate': { zh: '私有模式', en: 'Private mode' },
  'overview.hostLabel': { zh: '当前编排宿主', en: 'Orchestrator host' },
  'overview.hostUnmanaged': { zh: '未接管', en: 'Unmanaged' },
  'overview.workerLabel': { zh: '默认 Worker CLI 与模型', en: 'Default Worker CLI & model' },
  'overview.workerUnset': { zh: '未配置 Worker', en: 'No Worker configured' },
  'overview.boardLink': { zh: 'GitHub 看板', en: 'GitHub board' },
  'overview.autoSyncOff': { zh: '自动同步未开启', en: 'Auto-sync off' },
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
  }
} as const

export type MessageKey = keyof typeof MESSAGES
